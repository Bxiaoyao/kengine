import type { KnowledgeItem, PipelineRun, RawDocumentAttempt } from "../db/index.js";
import { recordFailure, type EngineContext, type Target } from "./engine.js";
import { extractKnowledge } from "./extraction.js";

export async function rescueDocument(
  source: RawDocumentAttempt,
  target: Target,
  { repo, telemetry, models }: EngineContext,
): Promise<{ run: PipelineRun; item: KnowledgeItem | null }> {
  const { run, attempt } = repo.transaction(() => {
    const run = repo.startRun({ topic_id: target.topic.id, node_id: target.node.id });
    const attempt = repo.createRescueAttempt(source.raw_doc_id, run.id, source.id);
    return { run, attempt };
  });
  telemetry.notice("人工捞回 · 跳过 L3，卡片评分来自结构化抽取模型。");

  let item: KnowledgeItem | null = null;
  let completed: PipelineRun;
  try {
    const envelope = await telemetry.stage("stage4", () => extractKnowledge(attempt, target, models));
    item = repo.transaction(() => {
      const existing = repo.getItemForRawDocument(source.raw_doc_id);
      if (existing) {
        repo.updateRawAttempt(attempt.id, { funnel_status: "REJECT_L1_DUPLICATE", reject_reason: "另一轮已保留此来源" });
        return null;
      }
      const saved = repo.insertKnowledgeItem({
        topic_id: target.topic.id, node_id: target.node.id, raw_doc_id: source.raw_doc_id,
        raw_attempt_id: attempt.id, source_url: source.canonical_url, envelope, embedding: null,
      });
      repo.updateRawAttempt(attempt.id, { funnel_status: "PASSED", reject_reason: null });
      return saved;
    });
  } catch (error) {
    recordFailure(repo, run.id, "stage4", error, attempt);
  } finally {
    completed = repo.finishRun(run.id, telemetry.totals(0, Number(item !== null)));
  }
  return { run: completed, item };
}
