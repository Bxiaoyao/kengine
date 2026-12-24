import { describe, expect, it } from "vitest";
import { openDatabase, Repository } from "../src/db/index.js";
import { candidatesFromItem, mergeDiscoveries } from "../src/pipeline/explore/candidates.js";
import { trialDiscoveries } from "../src/pipeline/explore/catalog.js";
import { answerLocalQuestion } from "../src/pipeline/explore/questions.js";
import { loadToday } from "../src/pipeline/explore/today.js";
import type { KnowledgeEnvelope } from "../src/schemas/index.js";

const route = [{ code: "L1-01", stage: "L1" as const, title: "建立基线", deliverable: "提交基线文档" }];
const blog: KnowledgeEnvelope = {
  item_type: "BLOG", title: "分组指标会骗人", one_line_summary: "先看构成", knowledge_delta: "分组上升不等于整体上升",
  candidate_claims: ["先核对样本构成"], evidence_quotes: ["两组都进步时，合计仍可能下降。"],
  scores: { total: 8, anti_ad: 9, specificity: 8, novelty: 7, timeliness: 8 },
  payload: {
    core_thesis: "先看构成再看总数", key_tradeoffs: [], counter_intuitive_points: ["两组都进步时，合计仍可能下降。"],
    applicable_scenarios: ["比较两个版本"], limitations_or_bias: "演示情境",
  },
};

function seed(repo: Repository, name: string, envelope: KnowledgeEnvelope, markdown: string) {
  const topic = repo.createTopicWithNodes({ name, domain_type: "OPEN_TECH" }, route);
  const node = repo.listNodes(topic.id)[0]!;
  const run = repo.startRun({ topic_id: topic.id, node_id: node.id });
  const source = repo.recordRawDocument({
    run_id: run.id, node_id: node.id, canonical_url: `https://example.test/${encodeURIComponent(name)}`,
    raw_markdown: markdown, funnel_status: "PASSED",
  });
  const item = repo.insertKnowledgeItem({
    topic_id: topic.id, node_id: node.id, raw_doc_id: source.document.id, raw_attempt_id: source.attempt.id,
    source_url: source.document.canonical_url, envelope,
  });
  repo.finishRun(run.id, { total_fetched: 1, total_passed: 1, search_api_calls: 0, prompt_tokens: 0, completion_tokens: 0, estimated_cost_cny: 0, duration_ms: 10 });
  return { topic, item };
}

describe("P1 local discovery supply", () => {
  it("turns grounded cards into questions and drops items without usable evidence", () => {
    const db = openDatabase(":memory:");
    const repo = new Repository(db);
    const { topic, item } = seed(repo, "指标课", blog, "两组都进步时，合计仍可能下降。后文解释构成变化。");
    const cards = candidatesFromItem(item, topic);
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ kind: "counterexample", item_id: item.id, topic_id: topic.id });
    expect(cards[0]?.explanation).toContain("两组都进步时，合计仍可能下降。");
    const bare = { ...item, evidence_quotes: [] };
    expect(candidatesFromItem(bare, topic)).toEqual([]);
    db.close();
  });

  it("merges synonymous concepts and explains why a local card was chosen", () => {
    const db = openDatabase(":memory:");
    const repo = new Repository(db);
    seed(repo, "指标课", blog, "两组都进步时，合计仍可能下降。");
    const merged = mergeDiscoveries([
      trialDiscoveries[1]!,
      { ...trialDiscoveries[1]!, id: "dup-simpson", aliases: ["辛普森悖论"] },
    ]);
    expect(merged).toHaveLength(1);
    const today = loadToday(repo, new Date("2026-12-24T04:00:00.000Z"));
    expect(today.reason).toEqual(expect.any(String));
    expect(today.discovery?.title).toEqual(expect.any(String));
    db.close();
  });

  it("answers from local quotes without a model and keeps topics isolated", () => {
    const db = openDatabase(":memory:");
    const repo = new Repository(db);
    const first = seed(repo, "指标课", blog, "两组都进步时，合计仍可能下降。");
    const otherEnvelope: KnowledgeEnvelope = {
      ...blog, title: "另一主题的秘密笔记", evidence_quotes: ["只有这个主题写过秘密阈值。"],
      payload: { ...blog.payload, counter_intuitive_points: ["只有这个主题写过秘密阈值。"] },
    };
    const second = seed(repo, "另一主题", otherEnvelope, "只有这个主题写过秘密阈值。");
    const open = answerLocalQuestion(repo, "为什么合计仍可能下降");
    expect(open.used_model).toBe(false);
    expect(open.hits).toEqual([expect.objectContaining({ item_id: first.item.id, quote: expect.stringContaining("合计仍可能下降") })]);
    expect(open.hits[0]?.quote).not.toBe(first.item.title);
    const isolated = answerLocalQuestion(repo, "秘密阈值", [first.topic.id]);
    expect(isolated.hits).toEqual([]);
    expect(isolated.missing).toMatch(/本地资料/);
    const allowed = answerLocalQuestion(repo, "秘密阈值", [second.topic.id]);
    expect(allowed.hits[0]?.item_id).toBe(second.item.id);
    db.close();
  });

  it("persists reading breakpoints and drafts without confirming claims", () => {
    const db = openDatabase(":memory:");
    const repo = new Repository(db);
    const { item } = seed(repo, "指标课", blog, "两组都进步时，合计仍可能下降。");
    repo.discoveries.saveReadingProgress(item.id, { heading: "Start a project", scroll_ratio: 0.4, draft: "先核对构成" });
    expect(repo.discoveries.getReadingProgress(item.id)).toMatchObject({ heading: "Start a project", draft: "先核对构成" });
    expect(repo.listItemClaims(item.id).every((claim) => !claim.confirmed_by_user)).toBe(true);
    db.close();
  });
});
