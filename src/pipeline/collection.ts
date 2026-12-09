import { createHash } from "node:crypto";
import type { Config } from "../config.js";
import type { Repository, RawDocumentAttempt } from "../db/index.js";
import type { RawCandidate } from "../schemas/index.js";
import { acquireDocument, type JinaCircuitBreaker } from "../search/index.js";
import type { Telemetry } from "../telemetry.js";

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function candidateUrl(url: string): string {
  try {
    const parsed = new URL(url);
    parsed.hash = "";
    if (!parsed.username && !parsed.password) return parsed.href;
  } catch { /* Preserve an audit ID even when the source URL cannot be parsed. */ }
  return `urn:kengine:invalid:${createHash("sha256").update(url).digest("hex")}`;
}

export async function collectDocument(
  candidate: RawCandidate,
  context: { repo: Repository; config: Config; telemetry: Telemetry; nodeId: string; runId: string },
  options: {
    canonicalize?: (url: string) => string;
    rejectBeforeFetch?: string | null;
    acquired?: Awaited<ReturnType<typeof acquireDocument>>;
    jinaCircuit?: JinaCircuitBreaker;
  } = {},
): Promise<RawDocumentAttempt> {
  const { repo, config, telemetry, nodeId, runId } = context;
  const canonicalUrl = (options.canonicalize ?? candidateUrl)(candidate.url);
  const initialRejection = options.rejectBeforeFetch
    ? { funnel_status: "REJECT_L0_SPAM" as const, reject_reason: options.rejectBeforeFetch }
    : canonicalUrl.startsWith("urn:kengine:invalid:")
      ? { funnel_status: "FETCH_FAILED" as const, reject_reason: "来源无效或包含访问凭据" }
      : {};
  const result = repo.recordRawDocument({
    run_id: runId,
    node_id: nodeId,
    canonical_url: canonicalUrl,
    title: candidate.title,
    source_adapter: candidate.source_adapter,
    published_at: candidate.published_at,
    ...initialRejection,
  });
  if (result.attempt.funnel_status) return result.attempt;

  const document = options.acquired ?? await acquireDocument(candidate, config, telemetry, options.jinaCircuit)
    .catch((error: unknown) => ({
      ok: false as const,
      reason: errorMessage(error),
    }));
  if (document.ok) {
    return repo.updateRawAttempt(result.attempt.id, {
      raw_markdown: document.markdown,
      published_at: document.publishedAt ?? candidate.published_at ?? null,
    });
  }
  return repo.updateRawAttempt(result.attempt.id, {
    funnel_status: "FETCH_FAILED",
    reject_reason: document.reason,
  });
}
