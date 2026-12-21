import { createHash } from "node:crypto";
import { domainToASCII } from "node:url";
import { minimumBodyLength } from "../search/body.js";
import { formatSourceQuotaReason, hostWithoutWww } from "../source-quota.js";
import { deliverableMismatchReason, type AlignmentFocus } from "./alignment.js";
import type { OfficialSource } from "./official-sources.js";

const trackingParameters = new Set([
  "_ga", "_gl", "dclid", "fbclid", "gbraid", "gclid", "igshid", "mc_cid", "mc_eid",
  "mkt_tok", "msclkid", "spm", "spm_id_from", "wbraid",
]);
const credentialParameters = new Set([
  "access_token", "api_key", "authorization", "client_secret", "password", "refresh_token", "session_token", "token",
  "x-amz-credential", "x-amz-security-token", "x-amz-signature", "x-goog-credential", "x-goog-signature",
]);
const syntheticClip = /^clip:sha256:[\da-f]{64}$/iu;
const syntheticAudit = /^urn:kengine:invalid:[\da-f]{64}$/iu;

function auditUrl(url: string): string {
  return `urn:kengine:invalid:${createHash("sha256").update(url).digest("hex")}`;
}

export function normalizeUrl(url: string): string {
  const input = url.trim();
  if (syntheticClip.test(input) || syntheticAudit.test(input)) return input.toLowerCase();

  let parsed: URL;
  try {
    parsed = new URL(input);
  } catch {
    return auditUrl(input);
  }
  if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password) return auditUrl(input);

  const routeQuery = /^#!?\/[^?]*\?(.*)$/u.exec(parsed.hash)?.[1];
  if (routeQuery && Array.from(new URLSearchParams(routeQuery).keys()).some((name) => credentialParameters.has(name.toLowerCase()))) {
    return auditUrl(input);
  }
  for (const name of new Set(parsed.searchParams.keys())) {
    const normalized = name.toLowerCase();
    if (credentialParameters.has(normalized)) return auditUrl(input);
    if (normalized.startsWith("utm_") || trackingParameters.has(normalized)) parsed.searchParams.delete(name);
  }
  parsed.hostname = parsed.hostname.replace(/\.$/u, "");
  if (!/^#!?\//u.test(parsed.hash)) parsed.hash = "";
  // WHATWG sorting is stable, including each repeated parameter's value order.
  parsed.searchParams.sort();
  return parsed.href;
}

/** Default low-quality SEO / template domains merged with the local blacklist. */
export const DEFAULT_LOW_QUALITY_DOMAINS = ["php.cn", "tusij.com"] as const;

export function mergeDomainBlacklist(
  configured: Iterable<string>,
  defaults: readonly string[] = DEFAULT_LOW_QUALITY_DOMAINS,
): Set<string> {
  const merged = new Set<string>();
  for (const entry of [...defaults, ...configured]) {
    const blocked = domainToASCII(entry.trim().replace(/^\.|\.$/gu, "")).toLowerCase();
    if (blocked) merged.add(blocked);
  }
  return merged;
}

export function domainRejectReason(url: string, blacklist: ReadonlySet<string>): string | null {
  if (!blacklist.size) return null;
  let domain: string;
  try {
    domain = new URL(url).hostname.replace(/\.$/u, "").toLowerCase();
  } catch {
    return null;
  }
  if (!domain) return null;
  const bare = domain.replace(/^www\./u, "");
  for (const entry of blacklist) {
    const blocked = domainToASCII(entry.trim().replace(/^\.|\.$/gu, "")).toLowerCase();
    if (blocked && (domain === blocked || bare === blocked
      || domain.endsWith(`.${blocked}`) || bare.endsWith(`.${blocked}`))) {
      return `命中域名黑名单（${blocked}）`;
    }
  }
  return null;
}

const hardAdPath = /\/(?:peixun|zhaosheng|baoming)(?:\/|$)/iu;
const hardAdTitle = /培训哪家好|招生简章|地址\s*[-—–]\s*电话|学费多少|模板图片在线制作/u;

/** URL / title hard-ad checks used before HTTP fetch (0 network cost). */
export function prefetchRejectReason(
  url: string,
  title: string,
  blacklist: ReadonlySet<string>,
): string | null {
  const blocked = domainRejectReason(url, blacklist);
  if (blocked) return blocked;
  try {
    const path = new URL(url).pathname;
    if (hardAdPath.test(path)) return `URL 路径硬广特征（${path.match(hardAdPath)?.[0]}）`;
  } catch { /* invalid URLs are handled later */ }
  const heading = title.normalize("NFKC");
  const titleHit = hardAdTitle.exec(heading)?.[0];
  if (titleHit) return `标题硬广特征（${titleHit}）`;
  return null;
}

export function enforceDomainCap<T>(
  items: readonly T[],
  getUrl: (item: T) => string,
  maxPerDomain: number,
  official?: { host: string; limit: number; reserved: ReadonlySet<T> },
): { accepted: T[]; rejected: Array<{ item: T; reason: string }> } {
  const limit = Number.isFinite(maxPerDomain) ? Math.max(1, Math.floor(maxPerDomain)) : 2;
  const counts = new Map<string, number>();
  // Open extra slots only when there are relevant official documents to fill them.
  const officialLimit = official ? Math.max(Math.min(limit, official.limit), official.reserved.size) : limit;
  if (official) counts.set(official.host, official.reserved.size);
  const accepted: T[] = [];
  const rejected: Array<{ item: T; reason: string }> = [];
  for (const item of items) {
    const host = hostWithoutWww(getUrl(item));
    if (!host || official?.reserved.has(item)) {
      accepted.push(item);
      continue;
    }
    const hostLimit = host === official?.host ? officialLimit : limit;
    const used = counts.get(host) ?? 0;
    if (used >= hostLimit) {
      rejected.push({ item, reason: formatSourceQuotaReason(host, hostLimit) });
      continue;
    }
    counts.set(host, used + 1);
    accepted.push(item);
  }
  return { accepted, rejected };
}

/**
 * Apply blacklist / hard-ad / per-domain caps first, then take `limit`.
 * Blacklisted URLs must not consume the fetch budget.
 */
export function selectCandidatesForFetch<T>(
  items: readonly T[],
    getMeta: (item: T) => { url: string; title: string; contextText?: string },
  options: {
    limit: number;
    blacklist: ReadonlySet<string>;
    maxPerDomain: number;
    officialSource?: OfficialSource;
    alignment?: AlignmentFocus;
    preferCandidate?: (candidate: T, previous: T) => boolean;
  },
): {
  selected: T[];
  rejected: Array<{ item: T; reason: string }>;
  skippedBlacklist: number;
  skippedAlignment: number;
  skippedDomainCap: number;
} {
  const limit = Number.isFinite(options.limit) ? Math.max(1, Math.floor(options.limit)) : 20;
  const { officialSource } = options;
  const eligible = new Map<string, { item: T; officialRank: number | undefined; localeRank: number }>();
  const prefetchRejected = new Map<string, { item: T; reason: string }>();
  const alignmentRejected = new Map<string, { item: T; reason: string }>();
  for (const item of items) {
    const { url, title, contextText } = getMeta(item);
    let canonicalUrl = normalizeUrl(url);
    const officialUrl = officialSource ? new URL(canonicalUrl) : undefined;
    const officialRank = officialUrl && officialSource?.rank(officialUrl);
    let localeRank = 0;
    if (officialUrl && officialRank !== undefined) {
      const locale = officialUrl.searchParams.get("lang");
      if (locale) localeRank = /^zh(?:$|[-_])/iu.test(locale) ? 1 : 2;
      officialUrl.searchParams.delete("lang");
      canonicalUrl = officialUrl.href;
    }
    const reason = prefetchRejectReason(url, title, options.blacklist);
    const misaligned = !reason && options.alignment
      ? deliverableMismatchReason(title, url, options.alignment, contextText)
      : null;
    if (reason || misaligned) {
      const bucket = reason ? prefetchRejected : alignmentRejected;
      if (!eligible.has(canonicalUrl) && !prefetchRejected.has(canonicalUrl) && !alignmentRejected.has(canonicalUrl)) {
        bucket.set(canonicalUrl, { item, reason: reason ?? misaligned! });
      }
      continue;
    }
    prefetchRejected.delete(canonicalUrl);
    alignmentRejected.delete(canonicalUrl);
    const previous = eligible.get(canonicalUrl);
    if (!previous || options.preferCandidate?.(item, previous.item)
      || (localeRank < previous.localeRank && !options.preferCandidate?.(previous.item, item))) {
      eligible.set(canonicalUrl, { item, officialRank, localeRank });
    }
  }
  const candidates = [...eligible.values()];
  const officialCandidates = candidates.filter((entry) => entry.officialRank !== undefined);
  const firstOfficial = officialCandidates[0];
  const ranked = officialCandidates
    .sort((left, right) => (left.officialRank ?? Infinity) - (right.officialRank ?? Infinity))
    .slice(0, officialSource?.limit ?? 0);
  const reserved = new Set(ranked);
  // Keep the order of other sources and replace the first relevant hit with the ranked official documents.
  const ordered: typeof candidates = [];
  for (const entry of candidates) {
    if (entry === firstOfficial) ordered.push(...ranked);
    if (!reserved.has(entry)) ordered.push(entry);
  }
  const { accepted, rejected } = enforceDomainCap(
    ordered,
    (entry) => getMeta(entry.item).url,
    options.maxPerDomain,
    officialSource && reserved.size ? { host: officialSource.host, limit: officialSource.limit, reserved } : undefined,
  );
  return {
    selected: accepted.slice(0, limit).map(({ item }) => item),
    rejected: [
      ...prefetchRejected.values(),
      ...alignmentRejected.values(),
      ...rejected.map(({ item, reason }) => ({ item: item.item, reason })),
    ],
    skippedBlacklist: prefetchRejected.size,
    skippedAlignment: alignmentRejected.size,
    skippedDomainCap: rejected.length,
  };
}

function visibleText(markdown: string): string {
  return markdown
    .replace(/!?\[([^\[\]\n]*)\]\([^\s\n]+\)|https?:\/\/[^\s)]+/gu, "$1")
    .replace(/<\/?[a-z][^<>\n]*>/giu, "");
}

function countBodyCharacters(text: string): number {
  let length = 0;
  for (const _match of text.matchAll(/[\p{L}\p{N}]/gu)) length++;
  return length;
}

const hardAd = /扫码\s*(?:(?:即可|免费)\s*)?(?:(?:领取|领|获取|下载)\s*(?:资料|课件|模板|课程|SOP|福利)|进群|加群|加微(?:信)?|报名)|(?:加微(?:信)?|加我(?:的)?微信|添加微信|私信我)\s*(?:[：:]\s*|(?:免费)?(?:领(?:取)?|获取|进群|报名))|(?:回复|评论区留言)\s*(?:\d{3,}|[“"「]?(?:资料|福利|领资料|SOP)[”"」]?)|(?:(?:立即|马上|点击)\s*)?(?:报名|加入|购买)\s*(?:(?:本期|付费|免费|我的)\s*)?(?:训练营|课程|会员|私教)/giu;
const softAd = /训练营|零基础|保姆级|加微(?:信)?|知识付费|名额有限|限时(?:优惠|免费|活动)|进群(?:福利|交流)|月入过万|包教包会|保证变现|学完即赚/giu;
const exampleContext = /(?:例如|比如|示例|样例|原话|话术|样本|测试用例|提到|检测|拦截|屏蔽|过滤|不要|无需|禁止|请勿)[^。！？.!?\n]{0,22}$/u;

function* proseLines(markdown: string): Iterable<string> {
  let fence: string | undefined;
  for (const line of markdown.split(/\r?\n/u)) {
    const fenceMarker = /^ {0,3}(`{3,}|~{3,})/u.exec(line)?.[1];
    if (fenceMarker) {
      if (!fence) fence = fenceMarker;
      else if (fenceMarker.startsWith(fence) && !line.trim().slice(fenceMarker.length).trim()) fence = undefined;
      continue;
    }
    if (!fence && !/^(?: {4}|\t)/u.test(line)) yield line.replace(/`[^`\n]*`/gu, "");
  }
}

const truncatedBody = /登录后(?:继续|查看|阅读|才能查看)|付费解锁|开通会员(?:后)?查看|剩余\d+%\s*未读|展开全文|点击查看全文|内容已折叠|本文已隐藏|下载完整版|扫码查看完整/u;

export function truncatedBodyRejectReason(markdown: string, sourceAdapter?: string | null): string | null {
  const body = visibleText(markdown).normalize("NFKC");
  const length = countBodyCharacters(body);
  const minimum = minimumBodyLength(sourceAdapter);
  if (length < minimum) return `有效正文少于 ${minimum} 字（${length} 字）`;
  const ellipsis = body.match(/…|\.{3,}|……/gu)?.length ?? 0;
  if (truncatedBody.test(body) && length < Math.max(minimum * 2, 700)) {
    return "正文存在付费墙或登录截断特征，实质内容残缺";
  }
  if (ellipsis >= 5 && length < Math.max(minimum * 2, 700)) {
    return "正文省略过多，疑似未展开或截断内容";
  }
  return null;
}

export function l0RejectReason(input: {
  url: string;
  title: string;
  markdown: string;
  blacklist: ReadonlySet<string>;
  sourceAdapter?: string | null;
}): string | null {
  const blocked = domainRejectReason(input.url, input.blacklist);
  if (blocked) return blocked;

  const truncated = truncatedBodyRejectReason(input.markdown, input.sourceAdapter);
  if (truncated) return truncated;

  const body = visibleText(input.markdown).normalize("NFKC");
  const length = countBodyCharacters(body);

  let pitches = 0;
  let callsToAction = 0;
  let firstCall: string | undefined;
  const content = `${input.title.normalize("NFKC")}\n${body}`;
  for (const line of proseLines(content)) {
    for (const match of line.matchAll(hardAd)) {
      if (exampleContext.test(line.slice(Math.max(0, match.index - 28), match.index))) continue;
      callsToAction++;
      firstCall ??= match[0].trim();
    }
    for (const match of line.matchAll(softAd)) {
      if (!exampleContext.test(line.slice(Math.max(0, match.index - 28), match.index))) pitches++;
    }
  }
  if (!firstCall) return null;
  const density = (callsToAction * 3 + pitches) / length;
  if (density >= 0.006 && (callsToAction >= 2 || pitches >= 2)) {
    return `硬广引导密度过高（${firstCall}，${callsToAction} 处行动引导，${pitches} 处推广用语）`;
  }
  return null;
}

const eastAsian = /([\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}])/gu;
const words = /[\p{L}\p{N}]+/gu;

export function simhash64(text: string): string {
  const article = text.trimEnd().replace(
    /(?:\r?\n|^)[ \t]*(?:>[ \t]*)?(?:转载说明|转载声明|版权声明|文章来源)[：:][^\r\n]*$/u,
    "",
  );
  const normalized = visibleText(article).normalize("NFKC").toLowerCase().replace(eastAsian, " $1 ");
  const frequencies = new Map<string, number>();
  let previous: string | undefined;
  for (const [token] of normalized.matchAll(words)) {
    frequencies.set(token, (frequencies.get(token) ?? 0) + 1);
    if (previous !== undefined) {
      const pair = `${previous} ${token}`;
      frequencies.set(pair, (frequencies.get(pair) ?? 0) + 1);
    }
    previous = token;
  }

  const votes = new Int32Array(64);
  for (const [feature, frequency] of frequencies) {
    // Individual tokens retain fingerprints of lightly edited reposts. Pairs distinguish word order.
    const weight = Math.min(frequency, 16) * (feature.includes(" ") ? 1 : 4);
    const digest = createHash("sha256").update(feature).digest();
    for (let bit = 0; bit < votes.length; bit++) {
      const mask = 1 << (bit % 8);
      votes[bit] += digest[Math.floor(bit / 8)] & mask ? weight : -weight;
    }
  }
  let fingerprint = 0n;
  for (const [bit, vote] of votes.entries()) {
    if (vote > 0) fingerprint |= 1n << BigInt(bit);
  }
  return fingerprint.toString(16).padStart(16, "0");
}

const hexHash = /^[\da-f]{16}$/iu;

export function hammingDistance(left: string, right: string): number {
  if (!hexHash.test(left) || !hexHash.test(right)) return 64;
  let different = BigInt(`0x${left}`) ^ BigInt(`0x${right}`);
  let count = 0;
  while (different !== 0n) {
    different &= different - 1n;
    count++;
  }
  return count;
}

export function cosineSimilarity(left: readonly number[], right: readonly number[]): number {
  if (!left.length || left.length !== right.length) return 0;
  let leftScale = 0;
  let rightScale = 0;
  for (let index = 0; index < left.length; index++) {
    if (!Number.isFinite(left[index]) || !Number.isFinite(right[index])) return 0;
    leftScale = Math.max(leftScale, Math.abs(left[index]));
    rightScale = Math.max(rightScale, Math.abs(right[index]));
  }
  if (!leftScale || !rightScale) return 0;

  let dot = 0;
  let leftSquared = 0;
  let rightSquared = 0;
  for (let index = 0; index < left.length; index++) {
    const a = left[index] / leftScale;
    const b = right[index] / rightScale;
    dot += a * b;
    leftSquared += a * a;
    rightSquared += b * b;
  }
  return Math.max(-1, Math.min(1, dot / Math.sqrt(leftSquared * rightSquared)));
}

export function findSimilarEmbedding<T>(
  vector: readonly number[],
  items: readonly T[],
  getVector: (item: T) => readonly number[] | null,
): { item: T; similarity: number } | undefined {
  let best: { item: T; similarity: number } | undefined;
  for (const item of items) {
    const comparison = getVector(item);
    if (!comparison) continue;
    const similarity = cosineSimilarity(vector, comparison);
    if (similarity + Number.EPSILON < 0.86 || (best && similarity <= best.similarity)) continue;
    best = { item, similarity };
  }
  return best;
}
