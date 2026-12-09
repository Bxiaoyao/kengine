import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import { Agent, EnvHttpProxyAgent } from "undici";

let proxyDispatcher: EnvHttpProxyAgent | undefined;

/** Prefer HTTPS_PROXY / HTTP_PROXY when present (Jina and other fixed service endpoints). */
export function proxyDispatcherIfConfigured(): EnvHttpProxyAgent | undefined {
  if (!(process.env.HTTPS_PROXY || process.env.HTTP_PROXY || process.env.https_proxy || process.env.http_proxy)) {
    return undefined;
  }
  return proxyDispatcher ??= new EnvHttpProxyAgent();
}

export const MAX_DOCUMENT_BYTES = 2 * 1024 * 1024;
const MAX_JSON_BYTES = 12 * 1024 * 1024;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

const nonPublicIps = new BlockList();
for (const [address, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8],
  ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24],
  ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15],
  ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 3],
] as const) {
  nonPublicIps.addSubnet(address, prefix, "ipv4");
}
for (const [address, prefix] of [
  ["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20],
] as const) {
  nonPublicIps.addSubnet(address, prefix, "ipv6");
}
const globallyRoutedV6 = new BlockList();
globallyRoutedV6.addSubnet("2000::", 3, "ipv6");

export class UnsafeRemoteError extends Error {}

function publicIp(address: string): boolean {
  switch (isIP(address)) {
    case 4: return !nonPublicIps.check(address, "ipv4");
    case 6: return globallyRoutedV6.check(address, "ipv6") && !nonPublicIps.check(address, "ipv6");
    default: return false;
  }
}

function hostName(url: URL): string {
  return url.hostname.replace(/^\[|\]$|\.$/gu, "").toLowerCase();
}

export function publicUrl(value: string, base?: URL): URL {
  let url: URL;
  try {
    url = new URL(value, base);
  } catch {
    throw new UnsafeRemoteError("来源 URL 无效");
  }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
    throw new UnsafeRemoteError("来源必须是无凭据的公开 HTTP(S) URL");
  }
  const host = hostName(url);
  const internalName = !host.includes(".") || /\.(?:localhost|local|internal|lan|home|test|invalid|onion)$/u.test(host);
  if (isIP(host) ? !publicIp(host) : internalName) {
    throw new UnsafeRemoteError("来源指向非公开网络地址");
  }
  return url;
}

async function withAbort<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    void operation.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

export async function resolvePublicHost(url: URL, signal: AbortSignal) {
  const host = hostName(url);
  const family = isIP(host);
  const addresses = family ? [{ address: host, family }] : await withAbort(lookup(host, { all: true }), signal);
  if (!addresses.length || addresses.some(({ address }) => !publicIp(address))) {
    throw new UnsafeRemoteError("来源 DNS 指向非公开网络地址");
  }
  return addresses;
}

function discard(response: Response): void {
  void response.body?.cancel().catch(() => undefined);
}

async function readBytes(response: Response, maxBytes: number): Promise<Buffer> {
  if (Number(response.headers.get("content-length")) > maxBytes) {
    discard(response);
    throw new Error("响应超过大小限制");
  }
  const reader = response.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  let total = 0;
  const chunks: Uint8Array[] = [];
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return Buffer.concat(chunks, total);
      total += value.byteLength;
      if (total > maxBytes) throw new Error("响应超过大小限制");
      chunks.push(value);
    }
  } catch (error) {
    void reader.cancel().catch(() => undefined);
    throw error;
  } finally {
    reader.releaseLock();
  }
}

export async function serviceText(
  endpoint: string,
  options: RequestInit,
  timeoutMs: number,
  maxBytes = MAX_DOCUMENT_BYTES,
): Promise<string> {
  // All service endpoints are fixed. In particular, never forward API credentials across redirects.
  const proxy = proxyDispatcherIfConfigured();
  const response = await fetch(endpoint, {
    ...options,
    redirect: "error",
    signal: options.signal ?? AbortSignal.timeout(timeoutMs),
    ...(proxy ? { dispatcher: proxy } as RequestInit : {}),
  });
  if (!response.ok) {
    discard(response);
    throw new Error(`HTTP ${response.status}`);
  }
  return (await readBytes(response, maxBytes)).toString("utf8");
}

export async function serviceJson(endpoint: string, options: RequestInit, timeoutMs: number): Promise<unknown> {
  return JSON.parse(await serviceText(endpoint, options, timeoutMs, MAX_JSON_BYTES));
}

export async function readPublicPage(start: URL, timeoutMs: number) {
  const signal = AbortSignal.timeout(timeoutMs);
  let url = start;
  for (let redirects = 0; redirects <= 4; redirects++) {
    const addresses = await resolvePublicHost(url, signal);
    // Pin the actual connection to the DNS answers already checked above.
    const dispatcher = new Agent({
      connect: {
        lookup: (_host, options, callback) => {
          const first = addresses[0];
          if (options.all) callback(null, addresses);
          else callback(null, first.address, first.family);
        },
      },
    });
    try {
      const options: RequestInit & { dispatcher: Agent } = {
        redirect: "manual",
        signal,
        dispatcher,
        headers: { accept: "text/html,application/xhtml+xml,text/markdown,text/plain;q=0.9" },
      };
      const response = await fetch(url, options);
      if (REDIRECT_STATUSES.has(response.status)) {
        const location = response.headers.get("location");
        discard(response);
        if (!location) throw new Error("重定向缺少目标地址");
        url = publicUrl(location, url);
        continue;
      }
      if (!response.ok) {
        discard(response);
        throw new Error(`HTTP ${response.status}`);
      }
      const contentType = response.headers.get("content-type") ?? "";
      if (contentType && !/^(?:text\/(?:html|plain|markdown|x-markdown)|application\/xhtml\+xml)(?:;|$)/iu.test(contentType)) {
        discard(response);
        throw new Error("网页未返回 HTML 或文本正文");
      }
      return { bytes: await readBytes(response, MAX_DOCUMENT_BYTES), contentType, url };
    } finally {
      void dispatcher.destroy().catch(() => undefined);
    }
  }
  throw new Error("网页重定向次数超限");
}
