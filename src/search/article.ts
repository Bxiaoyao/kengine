import { Readability } from "@mozilla/readability";
import { JSDOM, VirtualConsole } from "jsdom";
import type { Config } from "../config.js";
import type { RawCandidate } from "../schemas/index.js";
import type { Telemetry } from "../telemetry.js";
import { minimumBodyLength } from "./body.js";
import { publicUrl, readPublicPage, resolvePublicHost, serviceJson, UnsafeRemoteError } from "./http.js";
import { stripLeadingChrome } from "./page-chrome.js";

type Article = { markdown: string; publishedAt?: string };
type AcquisitionResult = ({ ok: true } & Article) | { ok: false; reason: string };
const jinaFailureLimit = 2;
class JinaContentError extends Error {}
class JinaSourceError extends Error {}

/**
 * Per-run Jina Reader circuit breaker.
 * Caps concurrent Reader attempts so parallel fetches cannot exceed two consecutive service failures
 * before the rest of the run skips Reader fallback.
 */
export class JinaCircuitBreaker {
  private consecutiveFailures = 0;
  private inFlight = 0;
  private open = false;
  private readonly waiting: Array<(admitted: boolean) => void> = [];
  private readonly notice: (message: string) => void;

  constructor(notice: (message: string) => void = () => undefined) {
    this.notice = notice;
  }

  get tripped(): boolean {
    return this.open;
  }

  async run<T>(operation: () => Promise<T>): Promise<T | undefined> {
    if (!(await this.reserve())) return undefined;
    try {
      const result = await operation();
      this.consecutiveFailures = 0;
      return result;
    } catch (error) {
      if (isJinaServiceFailure(error)) this.consecutiveFailures++;
      else if (error instanceof JinaContentError) this.consecutiveFailures = 0;
      throw error;
    } finally {
      this.inFlight--;
      const justOpened = !this.open && this.consecutiveFailures >= jinaFailureLimit;
      if (justOpened) this.open = true;
      this.admitWaiting();
      if (justOpened) this.notice("Jina Reader 连续失败已达 2 次，本轮其余抓取跳过 Reader 降级。");
    }
  }

  private reserve(): Promise<boolean> {
    if (this.open) return Promise.resolve(false);
    return new Promise((resolve) => {
      this.waiting.push(resolve);
      this.admitWaiting();
    });
  }

  private admitWaiting(): void {
    // Every active request could fail. Hold later work until the outcome frees a slot.
    while (this.open || this.consecutiveFailures + this.inFlight < jinaFailureLimit) {
      const next = this.waiting.shift();
      if (!next) return;
      if (!this.open) this.inFlight++;
      next(!this.open);
    }
  }
}

function isJinaServiceFailure(error: unknown): boolean {
  if (error instanceof JinaSourceError) return false;
  const message = error instanceof Error ? error.message : String(error);
  return /timeout|aborted|AbortError|fetch failed|ECONN|ENOTFOUND|ETIMEDOUT|socket|HTTP (?:401|403|429|5\d\d)\b/iu.test(message);
}

export function normalizedDate(value: unknown): string | undefined {
  if (typeof value !== "string" || !/\d{4}/u.test(value)) return undefined;
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? undefined : date.toISOString();
}

function inlineText(value: string): string {
  return value.replace(/\s+/gu, " ").trim();
}

function fencedCode(text: string): string {
  let size = 3;
  for (const run of text.matchAll(/`+/gu)) size = Math.max(size, run[0].length + 1);
  const fence = "`".repeat(size);
  return `\n\n${fence}\n${text.trimEnd()}\n${fence}\n\n`;
}

const CODE_NOISE_SELECTOR = [
  '[aria-hidden="true"]',
  "[hidden]",
  ".sr-only",
  ".line-numbers",
  ".line-numbers-rows",
  ".line-number",
  ".lineno",
  ".lnt",
  "[data-line-number]",
  "button",
  ".copy",
  ".copy-button",
  ".codecopy",
  ".clipboard",
  ".clipboard-button",
  ".code-copy",
].join(", ");

const CODE_CONTAINER_SELECTOR = ".highlight, .code-block, .code-toolbar, .codehilite, .expressive-code, .sourceCode, [data-rehype-pretty-code-figure]";

function codeBlockText(node: Node): string {
  if (node.nodeType === 3) return node.nodeValue ?? "";
  if (node.nodeType !== 1) return "";
  if ((node as Element).tagName.toUpperCase() === "BR") return "\n";
  return Array.from(node.childNodes, codeBlockText).join("");
}

function removeMirroredCodeBranch(block: Element): void {
  // Only adjacent duplicate markup branches are mirrors. Repetition inside authored text is valid code.
  const branches = Array.from(block.childNodes).filter((node) => node.nodeType === 1 || node.textContent?.trim());
  if (branches.length !== 2) return;
  const [visible, mirror] = branches;
  if (visible.nodeType !== 1 || mirror.nodeType !== 1 || visible.nextSibling !== mirror || visible.nodeName !== mirror.nodeName) return;
  const text = codeBlockText(visible);
  if (text.trim().includes("\n") && text === codeBlockText(mirror)) mirror.parentNode?.removeChild(mirror);
}

function sanitizeExtractionDom(document: Document): void {
  for (const pre of document.querySelectorAll("pre")) {
    const decorations = pre.querySelectorAll(CODE_NOISE_SELECTOR);
    decorations.forEach((node) => node.remove());
    if (decorations.length || pre.closest(CODE_CONTAINER_SELECTOR)) {
      for (const code of pre.querySelectorAll("code")) removeMirroredCodeBranch(code);
      removeMirroredCodeBranch(pre);
    }
  }
  for (const container of document.querySelectorAll(CODE_CONTAINER_SELECTOR)) {
    if (!container.querySelector("pre")) continue;
    for (const child of Array.from(container.children)) {
      if (child.matches(CODE_NOISE_SELECTOR) && !child.matches("pre, code") && !child.querySelector("pre")) child.remove();
    }
  }
}

function markdownFromNode(node: Node): string {
  if (node.nodeType === 3) return (node.textContent ?? "").replace(/\s+/gu, " ");
  if (node.nodeType !== 1) return "";
  const element = node as Element;
  const tag = element.tagName.toUpperCase();
  if (tag === "PRE") return fencedCode(codeBlockText(element));
  if (tag === "BR") return "\n";
  if (["IFRAME", "SCRIPT", "STYLE", "TEMPLATE", "NOSCRIPT", "SVG"].includes(tag)) return "";
  const content = Array.from(node.childNodes, markdownFromNode).join("");
  const line = content.trim();
  if (!line && tag !== "HR") return content;
  if (/^H[1-6]$/u.test(tag)) return `\n\n${"#".repeat(Number(tag[1]))} ${inlineText(line)}\n\n`;
  switch (tag) {
    case "HR": return "\n\n---\n\n";
    case "LI": {
      const list = element.parentElement;
      const number = list?.tagName.toUpperCase() === "OL"
        ? (Number(list.getAttribute("start")) || 1) + Array.from(list.children).indexOf(element)
        : undefined;
      const marker = number === undefined ? "-" : `${number}.`;
      return `\n${marker} ${line.replace(/\n/gu, "\n  ")}`;
    }
    case "BLOCKQUOTE": return `\n\n${line.split("\n").map((part) => `> ${part}`.trimEnd()).join("\n")}\n\n`;
    case "TR": return `\n${Array.from(element.children, (cell) => inlineText(cell.textContent ?? "")).join(" | ")}\n`;
    case "ARTICLE": case "ASIDE": case "DIV": case "DL": case "DT": case "DD": case "FIGCAPTION":
    case "MAIN": case "P": case "SECTION": case "TABLE": case "UL": case "OL":
      return `\n\n${line}\n\n`;
    default: return content;
  }
}

function cleanMarkdown(value: string): string {
  return stripLeadingChrome(value.replace(/^\uFEFF/u, "").replace(/\u0000/gu, "").replace(/\r\n?/gu, "\n").trim());
}

function looksLikeHtml(value: string): boolean {
  return /^\s*(?:<!doctype\s+html|<(?:html|head|body|main|article|div|section|p)(?:\s|>))/iu.test(value);
}

const wallHeading = /^(?:just a moment(?:\.{3}|…)?|attention required!?|access denied|verify (?:that )?you(?:'re| are) (?:a )?human|checking your browser|security verification|403\s+forbidden|sign\s*in|log\s*in|登录|请登录|安全验证|访问受限|验证您是真人)(?:\s*[-|:–—].*|\s+to (?:continue|[^.]{1,80})|\s*[.!。！…]*)$/iu;
const wallMessage = /enable javascript and cookies to continue|verify (?:that )?you(?:'re| are) (?:a )?human to continue|performing security verification|please log in to (?:continue|read this article)|请完成安全验证|请登录后继续|登录后查看全文|登录后才能查看/iu;

function isWallTitle(title: unknown): boolean {
  return typeof title === "string" && wallHeading.test(inlineText(title));
}

function hasBody(markdown: string, title?: unknown, minimum = minimumBodyLength()): boolean {
  if (isWallTitle(title)) return false;
  const firstLine = markdown.split("\n", 1)[0].replace(/^#{1,6}\s+/u, "");
  if (isWallTitle(firstLine)) return false;
  const text = markdown.replace(/!?\[([^\]\n]*)\]\([^\s\n]+\)|https?:\/\/[^\s)]+/gu, "$1");
  const required = wallMessage.test(text) ? 700 : minimum;
  let size = 0;
  for (const _character of text.matchAll(/[\p{L}\p{N}]/gu)) {
    if (++size >= required) return true;
  }
  return false;
}

function parseHtml(
  input: string | Buffer,
  contentType = "text/html",
  url?: URL,
  minimum = minimumBodyLength(),
): Article {
  const dom = new JSDOM(input, { contentType, url: url?.href, virtualConsole: new VirtualConsole() });
  try {
    const { document } = dom.window;
    if (isWallTitle(document.title) || document.querySelector("#challenge-form, #cf-challenge-running")) {
      throw new Error("网页为访问验证或登录页");
    }
    const publishedMeta = document.querySelector([
      'meta[property="article:published_time"]',
      'meta[name="publishdate"]',
      'meta[name="date"]',
      'meta[itemprop="datePublished"]',
    ].join(", "))?.getAttribute("content");
    const publishedElement = document.querySelector(
      'time[itemprop="datePublished"], article time[datetime], [itemprop="datePublished"][datetime]',
    )?.getAttribute("datetime");
    sanitizeExtractionDom(document);
    const article = new Readability<Node>(document, {
      maxElemsToParse: 75_000,
      charThreshold: minimum,
      serializer: (element) => element,
    }).parse();
    const markdown = article?.content ? cleanMarkdown(markdownFromNode(article.content)) : "";
    if (!hasBody(markdown, article?.title, minimum)) throw new Error(`Readability 未取得有效正文（至少 ${minimum} 字）`);
    const publishedAt = normalizedDate(article?.publishedTime)
      ?? normalizedDate(publishedMeta)
      ?? normalizedDate(publishedElement);
    return { markdown, publishedAt };
  } finally {
    dom.window.close();
  }
}

function parseRaw(value: string, url?: URL, minimum = minimumBodyLength()): Article {
  if (looksLikeHtml(value)) return parseHtml(value, "text/html", url, minimum);
  return { markdown: cleanMarkdown(value) };
}

function decodeText(bytes: Buffer, contentType: string): string {
  const charset = /charset\s*=\s*["']?([\w-]+)/iu.exec(contentType)?.[1];
  try {
    return new TextDecoder(charset ?? "utf-8").decode(bytes);
  } catch {
    return bytes.toString("utf8");
  }
}

function withCandidateDate(article: Article, candidate: RawCandidate): AcquisitionResult {
  return { ok: true, ...article, publishedAt: article.publishedAt ?? normalizedDate(candidate.published_at) };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function acquireDocument(
  candidate: RawCandidate,
  config: Config,
  telemetry: Telemetry,
  jinaCircuit?: JinaCircuitBreaker,
): Promise<AcquisitionResult> {
  let url: URL | undefined;
  const manual = candidate.source_adapter === "manual";
  try {
    if (!manual || !candidate.url.startsWith("clip:")) url = publicUrl(candidate.url);
  } catch (error) {
    return { ok: false, reason: errorMessage(error) };
  }

  let clipFailure: string | undefined;
  if (candidate.raw_content !== undefined) {
    const minimum = minimumBodyLength(candidate.source_adapter);
    try {
      const article = parseRaw(candidate.raw_content, url, minimum);
      if (hasBody(article.markdown, undefined, minimum)) return withCandidateDate(article, candidate);
      if (manual) clipFailure = `剪藏正文少于 ${minimum} 字或内容为访问墙`;
    } catch (error) {
      if (manual) clipFailure = errorMessage(error);
    }
    // 剪藏正文已达可用长度时，直接采用，避免 --url 占位域名误走外网
    if (manual) {
      const compact = candidate.raw_content.replace(/\s+/g, "");
      if (compact.length >= 80) {
        return withCandidateDate({ markdown: candidate.raw_content }, candidate);
      }
      if (!url) return { ok: false, reason: clipFailure ?? "剪藏正文过短" };
      // 正文极短且带公开 URL：继续走下方抓取降级链
    }
  }
  if (!url) return { ok: false, reason: clipFailure ?? "剪藏未提供正文或公开 URL" };
  const source = url;
  let localFailure: string;
  try {
    const article = await telemetry.track({ kind: "fetch", provider: "http", stage: "acquisition" }, async () => {
      const page = await readPublicPage(source, config.fetchTimeoutMs);
      if (/^(?:text\/html|application\/xhtml\+xml)(?:;|$)/iu.test(page.contentType)) {
        return parseHtml(page.bytes, page.contentType, page.url);
      }
      const article = parseRaw(decodeText(page.bytes, page.contentType), page.url);
      if (!hasBody(article.markdown)) throw new Error("网页正文少于 300 字或内容为访问墙");
      return article;
    });
    return withCandidateDate(article, candidate);
  } catch (error) {
    if (error instanceof UnsafeRemoteError) return { ok: false, reason: errorMessage(error) };
    localFailure = errorMessage(error);
  }

  if (!config.jina.enabled) {
    return {
      ok: false,
      reason: [clipFailure, `本地抓取：${localFailure}`, "Jina Reader：已禁用"].filter(Boolean).join("；"),
    };
  }
  const jinaTimeoutMs = Math.min(config.jina.timeoutMs, config.fetchTimeoutMs);
  const readWithJina = async () => {
    const signal = AbortSignal.timeout(jinaTimeoutMs);
    try {
      await resolvePublicHost(source, signal);
    } catch (error) {
      throw new JinaSourceError(errorMessage(error), { cause: error });
    }
    return telemetry.track({
      kind: "reader",
      provider: "jina",
      stage: "acquisition",
      cnyPerThousandRequests: config.jina.cnyPerThousandRequests,
    }, async () => {
      const headers: Record<string, string> = {
        accept: "application/json",
        "content-type": "application/json",
        "x-respond-with": "markdown",
      };
      if (config.jina.apiKey) headers.authorization = `Bearer ${config.jina.apiKey}`;
      const response = await serviceJson("https://r.jina.ai/", {
        method: "POST",
        headers,
        body: JSON.stringify({ url: source.href }),
        signal,
      }, jinaTimeoutMs) as { data?: { content?: unknown; title?: unknown; publishedTime?: unknown } };
      const data = response?.data;
      const markdown = typeof data?.content === "string" ? cleanMarkdown(data.content) : "";
      if (!hasBody(markdown, data?.title)) throw new JinaContentError("Jina Reader 未取得有效正文（至少 300 字）");
      return { markdown, publishedAt: normalizedDate(data?.publishedTime) };
    });
  };
  try {
    const article = jinaCircuit ? await jinaCircuit.run(readWithJina) : await readWithJina();
    if (!article) {
      return {
        ok: false,
        reason: [clipFailure, `本地抓取：${localFailure}`, "Jina Reader 已熔断跳过"].filter(Boolean).join("；"),
      };
    }
    return withCandidateDate(article, candidate);
  } catch (error) {
    return {
      ok: false,
      reason: [clipFailure, `本地抓取：${localFailure}`, `Jina Reader：${errorMessage(error)}`].filter(Boolean).join("；"),
    };
  }
}

function unicodeBoundary(text: string, index: number): number {
  const codeUnit = text.charCodeAt(index);
  return codeUnit >= 0xdc00 && codeUnit <= 0xdfff ? index - 1 : index;
}

/** Keep source order and only send a bounded excerpt to the model. */
export function truncateForModel(text: string, limit = 8_000): string {
  const max = Number.isFinite(limit) ? Math.max(0, Math.min(8_000, Math.floor(limit))) : 8_000;
  if (text.length <= max) return text;
  const marker = "\n\n[… 省略部分正文 …]\n\n";
  if (max < marker.length * 3) return text.slice(0, unicodeBoundary(text, max));

  const budget = max - marker.length * 2;
  const headLimit = Math.floor(budget * 0.54);
  const tailLimit = Math.floor(budget * 0.32);
  const headBreak = text.lastIndexOf("\n", headLimit);
  const tailBreak = text.indexOf("\n", text.length - tailLimit);
  const headEnd = unicodeBoundary(text, headBreak >= headLimit * 0.85 ? headBreak : headLimit);
  const tailStart = tailBreak !== -1 && tailBreak < text.length - tailLimit * 0.85
    ? tailBreak + 1
    : unicodeBoundary(text, text.length - tailLimit + 1);
  const head = text.slice(0, headEnd).trimEnd();
  const tail = text.slice(tailStart).trimStart();

  const remaining = budget - head.length - tail.length;
  const headings: string[] = [];
  let headingSize = 0;
  let fence: string | undefined;
  for (const match of text.matchAll(/^ {0,3}(?:(`{3,}|~{3,}).*|(#{1,6}[\t ]+[^\n]+))$/gmu)) {
    if (match[1]) {
      if (!fence) fence = match[1];
      else if (match[1].startsWith(fence)) fence = undefined;
      continue;
    }
    if (fence || match.index <= headEnd || match.index + match[0].length >= tailStart) continue;
    const heading = match[2].trimEnd();
    if (heading.length > 200 || headingSize + heading.length + 2 > remaining) continue;
    headings.push(heading);
    headingSize += heading.length + 2;
  }
  return [head, headings.join("\n\n"), tail].filter(Boolean).join(marker);
}
