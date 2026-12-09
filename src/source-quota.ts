import type { RawDocumentAttempt } from "./db/types.js";

export const sourceQuotaLabel = "来源配额跳过";

export function hostWithoutWww(url: string): string | null {
  try {
    return new URL(url).hostname.replace(/\.$/u, "").replace(/^www\./iu, "").toLowerCase();
  } catch {
    return null;
  }
}

export function formatSourceQuotaReason(host: string, limit: number): string {
  return `${sourceQuotaLabel}（${host}，上限 ${limit} 篇）`;
}

export function sourceQuotaReason(attempt: Pick<RawDocumentAttempt, "canonical_url" | "funnel_status" | "reject_reason">): string | null {
  if (attempt.funnel_status !== "REJECT_L0_SPAM" || !attempt.reject_reason) return null;
  if (/^来源配额跳过（[^，\s]+，上限 \d+ 篇）$/u.test(attempt.reject_reason)) return attempt.reject_reason;
  const legacy = /^单域名候选超限（上限 (\d+) 篇）$/u.exec(attempt.reject_reason);
  if (!legacy) return null;
  return formatSourceQuotaReason(hostWithoutWww(attempt.canonical_url) || "未知来源", Number(legacy[1]));
}
