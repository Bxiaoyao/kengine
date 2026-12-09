import { describe, expect, it } from "vitest";
import {
  curriculumSchema,
  judgeResultSchema,
  knowledgeEnvelopeSchema,
  queryPlanSchema,
  type Curriculum,
} from "../src/schemas/index.js";

function curriculum(): Curriculum {
  return {
    nodes: (["L1", "L2", "L3", "L4"] as const).flatMap((stage, index, stages) => (
      ["01", "02"].map((suffix) => ({
        id: `${stage}-${suffix}`,
        stage,
        title: `检索评测 ${stage}-${suffix}`,
        deliverable: "提交固定样本集上的指标报告",
        prerequisite_ids: index === 0 ? [] : [`${stages[index - 1]}-01`],
        search_hints: ["检索评估 benchmark"],
        status: "active" as const,
      }))
    )),
  };
}

const dimensions = { specificity: 8, novelty: 8, timeliness: 7, anti_ad: 9 };
const envelope = {
  title: "混合检索案例",
  one_line_summary: "使用固定查询集比较两个排序器",
  knowledge_delta: "用失败查询定位融合权重的影响",
  candidate_claims: ["按查询类型归因能够发现聚合指标隐藏的回归"],
  evidence_quotes: ["融合后 Recall@10 从 58% 升到 67%。"],
  scores: { ...dimensions, total: 8 },
};
const casePayload = {
  background_context: "原系统只使用文本检索",
  tools_and_stack: ["SQLite"],
  quantified_metrics: ["Recall@10 从 58% 升到 67%"],
  workflow_steps: [
    { phase: "样本", detail: "固定 100 条已标注查询" },
    { phase: "对照", detail: "保留同一索引下单路评测结果" },
    { phase: "对比", detail: "用同一查询集重跑融合排序" },
  ],
  adaptation_hint: "从现有日志抽样构造对照集",
};

describe("model response schemas", () => {
  it("accepts an eight-node roadmap and detects missing or cyclic references", () => {
    const output = curriculum();
    expect(curriculumSchema.safeParse(output).success).toBe(true);
    output.nodes[0].prerequisite_ids = ["L1-02"];
    output.nodes[1].prerequisite_ids = ["L1-01", "L1-99"];
    const parsed = curriculumSchema.safeParse(output);
    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      expect(parsed.error.issues.map(({ message }) => message)).toEqual(
        expect.arrayContaining(["前置节点不存在", "前置关系必须构成有向无环图"]),
      );
    }
  });

  it("requires four to six unique queries covering all three intents", () => {
    const queries = [
      { intent_type: "TUTORIAL", query_text: "RRF 重排实践" },
      { intent_type: "BLOG", query_text: "RRF failure modes benchmark" },
      { intent_type: "CASE_STUDY", query_text: "RRF 线上复盘 跑分" },
      { intent_type: "CASE_STUDY", query_text: "RRF evaluation repository" },
    ];
    expect(queryPlanSchema.safeParse({ queries }).success).toBe(true);
    expect(queryPlanSchema.safeParse({ queries: [...queries, { ...queries[0], query_text: "rrf   重排实践" }] }).success).toBe(false);
    expect(queryPlanSchema.safeParse({ queries: queries.map((q) => ({ ...q, intent_type: "BLOG" })) }).success).toBe(false);
  });

  it("rejects unexpected score dimensions and invalid values", () => {
    const output = { item_type: "BLOG", scores: dimensions, knowledge_delta: "覆盖失败查询", limitation: null, reject_reason: null };
    expect(judgeResultSchema.safeParse(output).success).toBe(true);
    expect(judgeResultSchema.safeParse({ ...output, scores: { ...dimensions, novelty: 11 } }).success).toBe(false);
    expect(judgeResultSchema.safeParse({ ...output, scores: { ...dimensions, total: 8 } }).success).toBe(false);
  });

  it("requires a recognized judgment type and a short or null limitation", () => {
    const output = { item_type: "TUTORIAL", scores: dimensions, knowledge_delta: "覆盖失败查询", limitation: "缺少轨迹判分标准", reject_reason: null };
    expect(judgeResultSchema.safeParse(output).success).toBe(true);
    expect(judgeResultSchema.safeParse({ ...output, item_type: "REPORT" }).success).toBe(false);
    expect(judgeResultSchema.safeParse({ ...output, item_type: undefined }).success).toBe(false);
    expect(judgeResultSchema.safeParse({ ...output, limitation: undefined }).success).toBe(false);
    expect(judgeResultSchema.safeParse({ ...output, limitation: "  " }).success).toBe(false);
    expect(judgeResultSchema.safeParse({ ...output, limitation: "过".repeat(81) }).success).toBe(false);
  });

  it("accepts the three distinct card payloads", () => {
    const tutorial = { ...envelope, item_type: "TUTORIAL", payload: {
      target_stage: "L3",
      prerequisites: [],
      estimated_read_mins: 15,
      core_concepts: [{ term: "RRF", plain_explanation: "按名次融合检索结果" }],
      actionable_steps: [{ step_no: 1, action: "在固定查询集跑两种排序" }],
      verification_task: "计算 Recall@10",
    } };
    const blog = { ...envelope, item_type: "BLOG", payload: {
      core_thesis: "长尾查询更需要比较不同排序策略",
      key_tradeoffs: [],
      counter_intuitive_points: [],
      applicable_scenarios: ["检索错误集中在长尾样本"],
      limitations_or_bias: "只有单站点评测",
    } };
    const caseStudy = { ...envelope, item_type: "CASE_STUDY", payload: casePayload };
    for (const output of [tutorial, blog, caseStudy]) {
      expect(knowledgeEnvelopeSchema.safeParse(output).success).toBe(true);
    }
    expect(knowledgeEnvelopeSchema.safeParse({ ...blog, payload: { ...blog.payload, extra: true } }).success).toBe(false);
    expect(knowledgeEnvelopeSchema.safeParse({ ...blog, item_type: "TUTORIAL" }).success).toBe(false);
  });

  it("rejects case studies with too few steps, missing metrics, or missing quotes", () => {
    const output = { ...envelope, item_type: "CASE_STUDY", payload: casePayload };
    expect(knowledgeEnvelopeSchema.safeParse({ ...output, evidence_quotes: [] }).success).toBe(false);
    expect(knowledgeEnvelopeSchema.safeParse({ ...output, payload: { ...casePayload, quantified_metrics: [] } }).success).toBe(false);
    expect(knowledgeEnvelopeSchema.safeParse({ ...output, payload: { ...casePayload, workflow_steps: casePayload.workflow_steps.slice(0, 2) } }).success).toBe(false);
  });
});
