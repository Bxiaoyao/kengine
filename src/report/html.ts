import { normalizeUrl } from "../pipeline/filter.js";

const htmlEntities: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

export function escapeHtml(value: string | number): string {
  return String(value).replace(/[&<>"']/gu, (character) => htmlEntities[character]);
}

export function safeSource(url: string): string | undefined {
  try {
    const parsed = new URL(url);
    if (!["http:", "https:"].includes(parsed.protocol) || normalizeUrl(url).startsWith("urn:kengine:invalid:")) return undefined;
    return parsed.href;
  } catch { /* Some sources are content-addressed local clips. */ }
  return undefined;
}

export function sourceLink(url: string, label?: string): string {
  const href = safeSource(url);
  const localId = /^(?:clip:sha256:|urn:kengine:invalid:)[\da-f]{64}$/iu.test(url) ? url : "来源地址不可用";
  const caption = escapeHtml(label ?? href ?? localId);
  return href
    ? `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${caption}</a>`
    : `<span>${caption}</span>`;
}

export function safeItemId(id: string): boolean {
  return /^[a-z\d][a-z\d_.-]{0,127}$/iu.test(id);
}

export function textList(entries: readonly string[], tag: "ul" | "ol" = "ul"): string {
  if (!entries.length) return "";
  return `<${tag}>${entries.map((entry) => `<li>${escapeHtml(entry)}</li>`).join("")}</${tag}>`;
}

export function formatNumber(number: number | null | undefined): string {
  return typeof number === "number" && Number.isFinite(number) ? escapeHtml(number.toLocaleString("zh-CN")) : "—";
}

export function formatCost(number: number | null): string {
  return typeof number === "number" && Number.isFinite(number)
    ? `¥${escapeHtml(number.toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 8 }))}`
    : "未知";
}

const shanghaiDate = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

export function reportDate(value: string): Date {
  const iso = value.replace(" ", "T");
  return new Date(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?$/u.test(iso) ? `${iso}Z` : value);
}

export function displayTime(value: string): string {
  const date = reportDate(value);
  if (Number.isNaN(date.valueOf())) return escapeHtml(value);
  return `<time datetime="${date.toISOString()}" title="Asia/Shanghai">${escapeHtml(shanghaiDate.format(date))} 北京时间</time>`;
}

export function displayPublishedDate(value: string | null | undefined): string {
  const date = value ? reportDate(value) : undefined;
  if (!date || Number.isNaN(date.valueOf())) return "发布日期未记录";
  const day = shanghaiDate.format(date).slice(0, 10);
  return `发布 <time datetime="${day}">${day}</time>`;
}
