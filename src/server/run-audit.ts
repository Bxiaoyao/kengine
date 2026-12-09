import type { Repository } from "../db/index.js";
import type { DeadLetter, KnowledgeItem, PipelineRun, RawDocumentAttempt, SearchFrontier } from "../db/types.js";
import { CURRICULUM_PREVIEW_NOTICE } from "../pipeline/curriculum.js";

export type RunKind = "route_build" | "route_preview" | "radar" | "clip" | "rescue" | "unknown";

type AuditNode = { id: string; title: string; code: string; archived: boolean };
type AuditQuery = Pick<SearchFrontier, "id" | "query_text" | "adapter_name" | "results_fetched" | "results_passed" | "failure_reason">;
type AuditItem<T> = T extends object ? Omit<T, "embedding"> : never;

export type RunHistoryEntry = PipelineRun & { kind: RunKind; node: Omit<AuditNode, "id"> | null };
export type AuditAttempt = Omit<RawDocumentAttempt, "raw_markdown"> & {
  has_body: boolean;
  can_rescue: boolean;
  rescued_item_id: string | null;
};
export interface AuditFunnel {
  raw_search_hits: number | null;
  selected_candidates: number | null;
  acquired_bodies: number | null;
  reused_bodies: number | null;
  knowledge_cards: number | null;
  matched_anchors: number | null;
}
export interface RunAudit {
  run: RunHistoryEntry;
  funnel: AuditFunnel;
  attempts: AuditAttempt[];
  items: AuditItem<KnowledgeItem>[];
  deadLetters: Omit<DeadLetter, "response_text">[];
  queries: AuditQuery[];
}

function runKind(run: PipelineRun, hasManualSource: boolean, hasQueryRecord: boolean): RunKind {
  const stages = Object.keys(run.stage_timings_ms);
  if (run.node_id === null) {
    if (run.notices.includes(CURRICULUM_PREVIEW_NOTICE) || stages.some(stage => stage.startsWith("stage0.preview."))) return "route_preview";
    if (stages.some(stage => stage === "stage0" || stage.startsWith("stage0."))) return "route_build";
    return "unknown";
  }
  if (run.notices.some(notice => notice.startsWith("人工捞回 ·"))) return "rescue";
  if (hasQueryRecord || stages.includes("stage1") || stages.includes("stage2_search")) return "radar";
  if (hasManualSource && run.finished_at !== null) return "clip";
  return "unknown";
}

function historyEntry(run: PipelineRun, node: AuditNode | undefined, kind: RunKind): RunHistoryEntry {
  return { ...run, kind, node: node ? { title: node.title, code: node.code, archived: node.archived } : null };
}

export function listRunHistory(repo: Repository, topicId: string): RunHistoryEntry[] {
  const nodes = new Map(repo.listRunAuditNodes(topicId).map(node => [node.id, node]));
  const manual = new Set(repo.listManualRunIds(topicId));
  const searched = new Set(repo.listSearchRunIds(topicId));
  return repo.listTopicRuns(topicId).map(run =>
    historyEntry(run, run.node_id ? nodes.get(run.node_id) : undefined, runKind(run, manual.has(run.id), searched.has(run.id))));
}

export function auditRun(repo: Repository, record: PipelineRun, knownKind?: "radar" | "clip"): RunAudit {
  const records = repo.listRawAttempts(record.id);
  const node = record.node_id ? repo.listRunAuditNodes(record.topic_id).find(node => node.id === record.node_id) : undefined;
  const queries = repo.listRunSearchFrontiers(record.id).map(({
    id, query_text, adapter_name, results_fetched, results_passed, failure_reason,
  }) => ({ id, query_text, adapter_name, results_fetched, results_passed, failure_reason }));
  const kind = knownKind ?? runKind(record, records.some(attempt => attempt.source_adapter === "manual"), queries.length > 0);
  const run = historyEntry(record, node, kind);
  const attempts = records.map(({ raw_markdown, ...attempt }) => {
    const hasBody = !!raw_markdown?.trim();
    const eligibility = hasBody && attempt.funnel_status !== "PASSED"
      && repo.getRescuableAttempt(attempt.raw_doc_id, attempt.id) !== undefined;
    const rescued = eligibility ? repo.getItemForRawDocument(attempt.raw_doc_id) : undefined;
    return {
      ...attempt, has_body: hasBody,
      can_rescue: eligibility && !rescued && !!node && !node.archived,
      rescued_item_id: rescued?.id ?? null,
    };
  });
  const items = repo.listRunItems(run.id).map(({ embedding: _embedding, ...item }) => item);
  const deadLetters = repo.listDeadLetters(run.id).map(({ response_text: _response, ...letter }) => letter);
  const isRoute = kind === "route_build" || kind === "route_preview";
  const collects = kind === "radar" || kind === "clip";
  const bodies = attempts.filter(attempt => attempt.has_body).length;
  const funnel = {
    raw_search_hits: isRoute ? run.total_fetched : queries.length ? queries.reduce((hits, query) => hits + query.results_fetched, 0) : null,
    selected_candidates: collects ? run.total_fetched : null,
    acquired_bodies: collects ? bodies : null,
    reused_bodies: kind === "rescue" ? bodies : null,
    knowledge_cards: isRoute ? null : items.length,
    matched_anchors: isRoute ? run.total_passed : null,
  };
  return { run, funnel, attempts, items, deadLetters, queries };
}
