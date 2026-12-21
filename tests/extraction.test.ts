import type { ClientOptions } from "openai";
import { describe, expect, it, vi } from "vitest";
import { parseConfig } from "../src/config.js";
import type { CurriculumNode, RawDocumentAttempt, Topic } from "../src/db/index.js";
import { createModelGateway, ModelOutputError } from "../src/models/index.js";
import { extractKnowledge } from "../src/pipeline/extraction.js";
import type { Judgment } from "../src/pipeline/judge.js";
import type { KnowledgeEnvelope } from "../src/schemas/index.js";
import { Telemetry } from "../src/telemetry.js";

const timestamp = new Date().toISOString();
const topic: Topic = {
  id: "topic", name: "混合检索", domain_type: "OPEN_TECH", user_background: null, created_at: timestamp,
};
const node: CurriculumNode = {
  id: "node", topic_id: topic.id, code: "L3-01", stage: "L3", title: "测量重排延迟", deliverable: "提交延迟对照",
  prerequisite_ids: [], search_hints: [], order_index: 0, status: "active",
};
const judgment: Judgment = {
  passed: true,
  itemType: "CASE_STUDY",
  limitation: null,
  scores: { specificity: 9, novelty: 8, timeliness: 9, anti_ad: 8, total: 8.5 },
  knowledgeDelta: "先固定候选排序，再比较单条和批量重排的延迟。",
  rejectReason: null,
};
const context = { topic, node, judgment };
const steps = ["将候选池配置为 50 条并固定抽样顺序。", "用相同查询集运行逐条重排。", "按固定分组运行批量重排。"];
const outcome = "在固定查询集上，实测延迟从 120 ms 降到 80 ms。";

function document(markdown: string): RawDocumentAttempt {
  return {
    id: 1, raw_doc_id: "doc", run_id: "run", node_id: node.id, canonical_url: "https://example.test/source",
    simhash: null, title: "重排批处理", source_adapter: "test", published_at: timestamp, raw_markdown: markdown,
    funnel_status: null, reject_reason: null, folded_into_item_id: null, is_original: true, is_duplicate: false,
    created_at: timestamp,
  };
}

const shared = {
  title: "重排批处理复盘",
  one_line_summary: "固定候选集后比较重排延迟。",
  knowledge_delta: "模型给出的独立评价。",
  candidate_claims: ["对照实验固定查询集和候选排序。"],
  evidence_quotes: [...steps, outcome],
  scores: { specificity: 0, novelty: 0, timeliness: 0, anti_ad: 0, total: 0 },
};
const caseStudy = {
  ...shared,
  item_type: "CASE_STUDY",
  payload: {
    background_context: "同一个查询集上的混合检索重排。",
    tools_and_stack: ["批量重排器"],
    quantified_metrics: [outcome],
    workflow_steps: steps.map((detail, index) => ({ phase: `阶段${["甲", "乙", "丙"][index]}`, detail })),
    adaptation_hint: "固定候选排序后对照延迟。",
  },
} satisfies KnowledgeEnvelope;
const blog = {
  ...shared,
  item_type: "BLOG",
  payload: {
    core_thesis: "应通过固定查询集测量延迟。", key_tradeoffs: [], counter_intuitive_points: [],
    applicable_scenarios: [], limitations_or_bias: "单一查询集的结果可能不适用于其他数据。",
  },
} satisfies KnowledgeEnvelope;

function setup(...outputs: unknown[]) {
  const fetch = vi.fn<NonNullable<ClientOptions["fetch"]>>();
  for (const output of outputs) {
    fetch.mockResolvedValueOnce(Response.json({ choices: [{ message: { content: JSON.stringify(output) } }] }));
  }
  const telemetry = new Telemetry();
  const model = createModelGateway(parseConfig({ OPENAI_API_KEY: "test-key", LLM_MODEL_EXTRACTOR: "extractor-model" }), telemetry, { fetch });
  return { model, fetch, telemetry };
}

type MockFetch = ReturnType<typeof setup>["fetch"];
function requestBody(fetch: MockFetch, attempt: number) {
  return JSON.parse(String(fetch.mock.calls[attempt - 1][1]?.body));
}

describe("Stage 4 knowledge extraction", () => {
  it("passes the judge's form and rubric gap to a grounded tutorial", async () => {
    const step = "用确定性程序核对最终状态，再保存工具调用轨迹。";
    const limitation = "正文未提供可直接执行的轨迹量表";
    const accepted = {
      ...judgment, itemType: "TUTORIAL" as const, limitation,
    };
    const { model, fetch } = setup({
      ...shared, item_type: "TUTORIAL", evidence_quotes: [step],
      payload: {
        target_stage: "L3", prerequisites: [], estimated_read_mins: 3, core_concepts: [],
        actionable_steps: [{ step_no: 1, action: step }],
        verification_task: "自行补齐轨迹量表，输出最终状态断言与轨迹评分。",
      },
    });
    await expect(extractKnowledge(document(step), { ...context, judgment: accepted }, model))
      .resolves.toMatchObject({ item_type: "TUTORIAL", payload: { verification_task: expect.stringContaining("自行补齐轨迹量表") } });
    expect(JSON.parse(requestBody(fetch, 1).messages[1].content).judgment)
      .toMatchObject({ item_type: "TUTORIAL", limitation });
    const instructions = requestBody(fetch, 1).messages[0].content;
    expect(instructions).toContain("按操作依赖排序");
    expect(instructions).toContain("随后运行待测 Agent 并核对结果与轨迹");
    expect(instructions).toContain("要提交哪些可检查的产物");
    expect(instructions).toContain("人能读懂的操作指令");
    expect(instructions).toContain("逐字原句只放入 evidence_quotes");
  });

  it("repairs tutorial steps with numbering that disagrees with execution order", async () => {
    const actions = ["编写校验器并确认预期状态。", "运行参考解法以校准校验器。"];
    const tutorial = {
      ...shared, item_type: "TUTORIAL", evidence_quotes: actions,
      payload: {
        target_stage: "L3", prerequisites: [], estimated_read_mins: 4, core_concepts: [],
        actionable_steps: actions.map((action, index) => ({ action, step_no: index + 1 })),
        verification_task: "记录校验器的运行结果。",
      },
    };
    const { model, fetch } = setup({ ...tutorial, payload: {
      ...tutorial.payload, actionable_steps: [...tutorial.payload.actionable_steps].reverse(),
    } }, tutorial);
    await expect(extractKnowledge(document(actions.join("\n")), context, model))
      .resolves.toMatchObject({ payload: { actionable_steps: tutorial.payload.actionable_steps } });
    const repair = JSON.parse(requestBody(fetch, 2).messages[2].content);
    expect(repair.validation_issues).toContainEqual(expect.stringContaining("按执行顺序排列步骤并从 1 连续编号"));
  });

  it("adds an omitted quote from the source when a tutorial action is itself verbatim", async () => {
    const action = "每个任务固定初始环境、指令和预期的最终状态。";
    const otherQuote = "每次试验从同一初始状态启动。";
    const { model, fetch } = setup({
      ...shared, item_type: "TUTORIAL", evidence_quotes: [otherQuote],
      payload: {
        target_stage: "L3", prerequisites: [], estimated_read_mins: 3, core_concepts: [],
        actionable_steps: [{ step_no: 1, action }], verification_task: "记录固定任务的验收结果。",
      },
    });
    await expect(extractKnowledge(document(action + otherQuote), context, model))
      .resolves.toMatchObject({ evidence_quotes: [otherQuote, action] });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("accepts a readable rephrasing with a verbatim source quote", async () => {
    const quote = "Before the eval, save the Promptfoo configuration and run the CSV fixtures.";
    const action = "先保存 Promptfoo 配置，再用 CSV 样本启动评测。";
    const { model, fetch } = setup({
      ...shared, item_type: "TUTORIAL", evidence_quotes: [quote],
      payload: {
        target_stage: "L3", prerequisites: [], estimated_read_mins: 4, core_concepts: [],
        actionable_steps: [{ step_no: 1, action }], verification_task: "检查所有样本都留下运行记录。",
      },
    });
    await expect(extractKnowledge(document(quote), context, model)).resolves.toMatchObject({
      evidence_quotes: [quote], payload: { actionable_steps: [{ step_no: 1, action }] },
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("keeps grounded reader enhancements and repairs invented quotes and mismatched metrics", async () => {
    const comparison = "在固定样本中实测通过率，调整前 55%，调整后 71%。";
    const first = "在每次回放之前固定候选排序。";
    const second = "对照实验应保存查询集与样本结果。";
    const enhanced = {
      ...blog, evidence_quotes: [comparison, first, second],
      annotations: [
        { id: "condition", quote: first, title: "锁定输入", explain: "固定候选顺序能控制排序的干扰。", action: "把候选列表留档。" },
        { id: "logging", quote: second, title: "保留证据", explain: "保存查询集有助于回放。", action: "归档本轮结果。" },
      ],
      interactive_exhibit: {
        kind: "metric_breakdown", eyebrow: "基线对照", title: "同组任务的通过率",
        rows: [{ metric: "通过率", beforeLabel: "调整前 55%", afterLabel: "调整后 71%", beforePct: 55, afterPct: 71 }],
        takeaway: "核对两个阶段的差异前要先固定样本。",
      },
      quiz: {
        prompt: "前后结果需要核对时，怎样设置样本？", correctId: "A",
        options: [
          { id: "A", text: "固定同一查询集", feedback: "这样对比的输入一致。" },
          { id: "B", text: "每次替换样本", feedback: "样本变化也会影响结果。" },
          { id: "C", text: "只保存最终分数", feedback: "缺少过程记录难以复盘。" },
        ],
      },
    };
    const invented = {
      ...enhanced,
      annotations: [{ ...enhanced.annotations[0], quote: "不存在的批注" }, enhanced.annotations[1]],
      interactive_exhibit: {
        ...enhanced.interactive_exhibit,
        rows: [{ ...enhanced.interactive_exhibit.rows[0], afterPct: 80 }],
      },
    };
    const { model, fetch } = setup(invented, enhanced);
    await expect(extractKnowledge(document([comparison, first, second].join("\n")), context, model)).resolves.toMatchObject({
      annotations: enhanced.annotations, interactive_exhibit: enhanced.interactive_exhibit, quiz: enhanced.quiz,
    });
    const repair = JSON.parse(requestBody(fetch, 2).messages[2].content);
    expect(repair.validation_issues).toEqual(expect.arrayContaining([
      expect.stringContaining("$.annotations[0].quote"), expect.stringContaining("$.interactive_exhibit.rows[0]"),
    ]));
  });

  it("supports Stage 4-only rescue using grounded extraction with server-calculated scores", async () => {
    const { model, fetch } = setup({ ...blog, scores: { specificity: 8, novelty: 4, timeliness: 6, anti_ad: 10, total: 0 } });
    const result = await extractKnowledge(document([...steps, outcome].join("\n")), { topic, node }, model);
    expect(result.knowledge_delta).toBe(blog.knowledge_delta);
    expect(result.scores.total).toBeCloseTo(6.6);
    expect(JSON.parse(requestBody(fetch, 1).messages[1].content).judgment).toBeNull();
  });

  it("does not render a projected before/after pair as an observed exhibit", async () => {
    const comparison = "通过率调整前 55%，调整后 71%";
    const exhibit = {
      ...blog, evidence_quotes: [comparison],
      interactive_exhibit: {
        kind: "metric_breakdown", eyebrow: "实验", title: "通过率前后对照",
        rows: [{ metric: "通过率", beforeLabel: "调整前 55%", afterLabel: "调整后 71%", beforePct: 55, afterPct: 71 }],
        takeaway: "对照需要固定样本。",
      },
    };
    const { model, fetch } = setup(exhibit, { ...exhibit, interactive_exhibit: null });
    await expect(extractKnowledge(document(`实验目标为${comparison}。`), context, model))
      .resolves.toMatchObject({ interactive_exhibit: null });
    const repair = JSON.parse(requestBody(fetch, 2).messages[2].content);
    expect(repair.validation_issues).toEqual([expect.stringContaining("实际观测的逐字引文")]);
  });

  it("rejects tutorial actions that are code comments or bare config labels", async () => {
    const quote = "运行 npx promptfoo@latest init 初始化配置。";
    const bad = {
      ...shared, item_type: "TUTORIAL", evidence_quotes: [quote],
      payload: {
        target_stage: "L2", prerequisites: [], estimated_read_mins: 5, core_concepts: [],
        actionable_steps: [{ step_no: 1, action: "# Load vars from CSV" }],
        verification_task: "提交 eval 结果。",
      },
    };
    const fixed = {
      ...bad,
      payload: {
        ...bad.payload,
        actionable_steps: [{ step_no: 1, action: "运行 npx promptfoo@latest init 初始化配置" }],
      },
    };
    const { model, fetch } = setup(bad, fixed);
    await expect(extractKnowledge(document(quote), context, model))
      .resolves.toMatchObject({ payload: { actionable_steps: [{ action: "运行 npx promptfoo@latest init 初始化配置" }] } });
    const repair = JSON.parse(requestBody(fetch, 2).messages[2].content);
    expect(repair.validation_issues).toContainEqual(expect.stringContaining("人可读指令"));
  });

  it("uses the recorded source title for a missing or placeholder title", async () => {
    const raw = { ...document([...steps, outcome].join("\n")), title: "重排评测 2026" };
    const { model, fetch } = setup({ ...blog, title: "未命名条目" }, { ...blog, title: undefined });
    await expect(extractKnowledge(raw, context, model)).resolves.toMatchObject({ title: raw.title });
    await expect(extractKnowledge(raw, context, model)).resolves.toMatchObject({ title: raw.title });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("accepts equivalent number spellings and quotes that only differ by blank lines", async () => {
    const quote = "In an illustrative 150-task case, a 2.4-point lead carried a 95 percent interval from -3.1 to +8.2 points.";
    const spaced = "常见调整策略：\n\n- 增加流量分配 ：缩短周期";
    const source = `${quote}\nprint(estimate_duration(94384, 500000, 0.1))\n85% vs 78% 看起来差 7 个点。\n3 个点（85% vs 82%） | ~2000 | 差异小，要很多样本\n1 个点 | ~18000 | 接近噪声\n常见调整策略：\n\n \n\n- 增加流量分配 ：缩短周期`;
    const card = {
      ...blog,
      knowledge_delta: "对照实验要报告 95% 区间，而不是只看点估计。",
      candidate_claims: ["示意案例用了 150 个任务，日活按 500,000 估算实验天数，样本不够时 7 个百分点的差距也不能下结论。差距 3 个点约需 2000，1 个点约需更大样本。"],
      evidence_quotes: [quote, spaced],
      payload: { ...blog.payload, core_thesis: "小样本领先应报告 95% 区间。" },
      quiz: {
        prompt: "基线 3%，想检出 0.3 个百分点提升时，先算什么？",
        correctId: "A",
        options: [
          { id: "A", text: "每组样本量", feedback: "先固定可检测效应再算样本。" },
          { id: "B", text: "封面颜色", feedback: "颜色不是样本量公式的输入。" },
          { id: "C", text: "发布时段", feedback: "时段不是这一步的计算对象。" },
        ],
      },
    };
    const { model, fetch } = setup(card);
    await expect(extractKnowledge(document(source), {
      ...context,
      judgment: { ...judgment, itemType: "BLOG", knowledgeDelta: card.knowledge_delta },
    }, model)).resolves.toMatchObject({
      evidence_quotes: [
        quote,
        "常见调整策略：\n\n \n\n- 增加流量分配 ：缩短周期",
        "print(estimate_duration(94384, 500000, 0.1))",
        "85% vs 78% 看起来差 7 个点。",
        "3 个点（85% vs 82%） | ~2000 | 差异小，要很多样本",
        "1 个点 | ~18000 | 接近噪声",
      ],
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("rejects a mix of grounded and invented quotes even if more than half are grounded", async () => {
    const mixed = { ...blog, evidence_quotes: [...steps, "无法在原文找到的引语。"] };
    const { model } = setup(mixed, mixed);
    await expect(extractKnowledge(document([...steps, outcome].join("\n")), context, model))
      .rejects.toMatchObject({ attempts: 2, message: expect.stringContaining("逐字出现在完整正文中") });
  });

  it("accepts independently sourced steps and a measured outcome and preserves the judge scores", async () => {
    const { model, fetch } = setup(caseStudy);
    const markdown = [...steps, outcome].join("\r\n");

    const result = await extractKnowledge(document(markdown), context, model);

    expect(result).toMatchObject({ item_type: "CASE_STUDY", scores: judgment.scores, knowledge_delta: judgment.knowledgeDelta });
    expect(result.evidence_quotes).toEqual(shared.evidence_quotes);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(requestBody(fetch, 1)).toMatchObject({ model: "extractor-model", max_completion_tokens: 4_096 });
  });

  it("downgrades a clickbait case with fabricated results and no documented workflow to BLOG in one repair", async () => {
    const article = "点击进入课程。作者声称可以轻松月入过万。全文只介绍课程，未给出实测数据或操作过程。";
    const fallback = {
      ...blog,
      title: "推广文中的案例证据缺失",
      one_line_summary: "文章只介绍课程。",
      candidate_claims: ["文章未给出实测数据。"],
      evidence_quotes: ["全文只介绍课程，未给出实测数据或操作过程。"],
      payload: { ...blog.payload, core_thesis: "文章只介绍课程。", limitations_or_bias: "无法核实推广承诺。" },
    };
    const { model, fetch, telemetry } = setup(caseStudy, fallback);

    await expect(extractKnowledge(document(article), context, model)).resolves.toMatchObject({
      item_type: "BLOG", evidence_quotes: fallback.evidence_quotes,
    });
    expect(fetch).toHaveBeenCalledTimes(2);
    const repair = JSON.parse(requestBody(fetch, 2).messages[2].content);
    expect(repair.validation_issues).toEqual(expect.arrayContaining([
      expect.stringContaining("逐字"), expect.stringContaining("请改为 BLOG"),
    ]));
    expect(telemetry.totals(0, 0).api_calls?.map(({ ok }) => ok)).toEqual([false, true]);
  });

  it("requires an actual result even when all steps and the stated goal are quoted verbatim", async () => {
    const goal = "目标是在固定查询集上将延迟从 120 ms 降到 80 ms。";
    const first = {
      ...caseStudy,
      evidence_quotes: [...steps, goal],
      payload: { ...caseStudy.payload, quantified_metrics: [goal] },
    };
    const { model, fetch } = setup(first, first);

    const result = extractKnowledge(document([...steps, goal].join("\n")), context, model);

    await expect(result).rejects.toBeInstanceOf(ModelOutputError);
    await expect(result).rejects.toMatchObject({ attempts: 2, responseText: JSON.stringify(first) });
    expect(fetch).toHaveBeenCalledTimes(2);
    const repair = JSON.parse(requestBody(fetch, 2).messages[2].content);
    expect(repair.validation_issues).toEqual(expect.arrayContaining([
      expect.stringContaining("实际量化结果"), expect.stringContaining("请改为 BLOG"),
    ]));
  });

  it("rejects repetition and recognizes the schema error for fewer than three steps", async () => {
    for (const workflow_steps of [caseStudy.payload.workflow_steps.slice(0, 2), Array(3).fill(caseStudy.payload.workflow_steps[0])]) {
      const first = { ...caseStudy, payload: { ...caseStudy.payload, workflow_steps } };
      const { model, fetch } = setup(first, blog);

      await expect(extractKnowledge(document([...steps, outcome].join("\n")), context, model)).resolves.toMatchObject({ item_type: "BLOG" });
      expect(JSON.parse(requestBody(fetch, 2).messages[2].content).validation_issues).toEqual(
        expect.arrayContaining([expect.stringContaining("请改为 BLOG")]),
      );
    }
  });

  it("repairs on invented numerical claims or tutorial actions even when quotes exist", async () => {
    const invented = { ...blog, candidate_claims: ["批处理使延迟下降 90%。"] };
    const tutorial = {
      ...shared,
      item_type: "TUTORIAL" as const,
      payload: {
        target_stage: "L3" as const, prerequisites: [], estimated_read_mins: 5, core_concepts: [],
        actionable_steps: [{ step_no: 1, action: "调高 GPU 核心频率。" }], verification_task: "对照相同输入的延迟。",
      },
    };
    for (const first of [invented, tutorial]) {
      const { model, fetch } = setup(first, blog);

      await expect(extractKnowledge(document([...steps, outcome].join("\n")), context, model)).resolves.toMatchObject({ item_type: "BLOG" });
      const repair = JSON.parse(requestBody(fetch, 2).messages[2].content);
      expect(repair.validation_issues).toEqual([expect.stringContaining(first.item_type === "BLOG" ? "90%" : "操作必须")]);
    }
  });

  it("keeps a card when the judge copies a deliverable quantity the article does not contain", async () => {
    const unverifiedJudgment = { ...judgment, knowledgeDelta: "对照表显示延迟下降 90%。" };
    const { model, fetch } = setup(blog, blog);

    const result = await extractKnowledge(document([...steps, outcome].join("\n")), {
      ...context, judgment: unverifiedJudgment,
    }, model);

    expect(result.knowledge_delta).toBe("对照表显示延迟下降。");
    expect(result.knowledge_delta).not.toContain("90");
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("sends a bounded excerpt for long input while validating quotes against the full normalized source", async () => {
    const repeated = "正文补充🧪".repeat(4_000);
    const middle = "标注了固定候选排序的对照条件。";
    const { model, fetch } = setup({ ...blog, evidence_quotes: [middle] });

    const result = await extractKnowledge(document(`${repeated}\r\n${middle}\r\n${repeated}`), context, model);

    expect(result.evidence_quotes).toEqual([middle]);
    const input = JSON.parse(requestBody(fetch, 1).messages[1].content);
    expect(input.source.markdown).not.toContain(middle);
    expect(input.source.markdown.length).toBeLessThanOrEqual(8_000);
  });
});
