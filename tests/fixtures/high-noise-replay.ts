import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseConfig } from "../../src/config.js";
import { openDatabase, Repository } from "../../src/db/index.js";
import { createModelGateway } from "../../src/models/index.js";
import { initializeCurriculum } from "../../src/pipeline/curriculum.js";
import { runDiscovery } from "../../src/pipeline/engine.js";
import { writeDigest, type DigestData } from "../../src/report/index.js";
import { TavilyAdapter } from "../../src/search/index.js";
import { Telemetry } from "../../src/telemetry.js";

const publishedCase = "https://pdf.dfcfw.com/pdf/H3_AP202501101641881033_1.pdf#page=28";
const tutorialAction = "把发布时间、主题和展示位置记录在同一份对照表中";
const blogThesis = "搜索入口和推荐入口应分开回看";
const caseSteps = [
  "支持视频抽帧并作为封面推荐",
  "支持自主上传笔记以外的多张图片作为封面参与优选",
  "保持「自动优化」功能开启",
];
const caseResult = "CTR提升206%，跑量提升203%。";
const fixedClaim = "统一分母能减少跨组数据口径差异。";

interface Article {
  id: string;
  title: string;
  body: string;
  url?: string;
}

function example(id: string, title: string, paragraph: string): Article {
  return { id, title, body: paragraph.repeat(8) };
}

const tutorial = example("tutorial", "封面对照操作", tutorialAction + "。按流量入口分组，先留存原封面和对照版，再核对曝光分母、笔记主题与观察窗口。用表格记录切换日期、标题版本、异常说明和当时的截图。");
const blog = example("blog", "流量入口观察", blogThesis + "。对照封面在推荐和搜索入口的表现：推荐场景受读者兴趣、画面情绪和浏览节奏影响。主动搜索对应明确的问题和任务。融合报表会隐藏不同入口的表现方向，可先按动机整理留言。");
const study: Article = {
  id: "case", title: "美护创意优选案例", url: publishedCase,
  body: [
    ...caseSteps, caseResult,
    "以上是小红书公开课程的简短引文，结果来自其中展示的美护客户。该页对照原有创意与开启两项能力后的封面、标题和受众。具体品牌与样本量未披露，报告以平台自报的前后变化为限，保留了运营决策可以参考的对照项目。",
    "复盘时宜保存投放期与优化前的素材结构，并标记有可能改变受众组成的其他操作。视频抽帧和上传图片是相同投放功能下的两种素材准备选项。流程图根据公开操作重建，供渲染验证。",
    "对照看板还应标明收益口径和人群变化。在实际复测前先固定商品类别和预算条件，把创意改变造成的点击变化与投放规模变化分开记录，并保留同一观察期的基线。公开案例提供的是优化前后观察值，增量归因需要独立实验。",
  ].join("\n"),
};
const ad = example("ad", "零基础训练营报名", "报名训练营，扫码领资料，加微领资料，回复666领取资料，限时优惠，名额有限。欢迎通过加群了解操作步骤和课程安排。");
const old = example("old", "复用已知口径", fixedClaim + "归档封面对照的异常样本，检查筛选条件、数据版本、字段缺失和双重计数。按日期保存筛选记录，结论需对应观察单元与抽样批次。");
const rewrite = example("rewrite", "入口观察重述", "把主动检索的访客与刷流内容的人群拆开评判，并分开看封面在两个入口的表现。行为目的影响呈现方式，混总指标不容易定位两种路径的收益差异。分人群解释观察现象比泛讲平台技巧更有参考价值。");
const interrupted = example("interrupted", "投放归档故障样本", "使用留档模板记录封面对照的结算周期、创作者订单、预算节奏和媒体排期。把折扣活动、退货周期与用户客服排量写进项目复盘，便于日后检查运行条件。");

const curriculum = {
  nodes: ["L1", "L2", "L3", "L4"].flatMap((stage) => [1, 2].map((index) => ({
    id: stage + "-0" + index, stage, title: stage === "L3" ? "封面与入口效果验证" : "建立分组评测记录",
    deliverable: "保存原始截图和分流量入口的对照表",
    prerequisite_ids: [], search_hints: ["封面", "对照实验"], status: "active",
  }))),
};
const queries = { queries: [
  { query_text: "小红书创作者中心 封面对照 操作教程", intent_type: "TUTORIAL" },
  { query_text: "流量入口 数据复盘", intent_type: "BLOG" },
  { query_text: "创意优选 对照案例", intent_type: "CASE_STUDY" },
  { query_text: "入口人群 项目实战", intent_type: "CASE_STUDY" },
] };
const strong = { specificity: 9, novelty: 9, timeliness: 8, anti_ad: 9 };
const delta = "将入口差异与素材变化分别记录";

function card(title: string) {
  const envelope = { title, one_line_summary: delta, knowledge_delta: delta, candidate_claims: [delta], scores: { ...strong, total: 8.85 } };
  if (title === tutorial.title) return {
    ...envelope, item_type: "TUTORIAL", evidence_quotes: [tutorialAction],
    payload: {
      target_stage: "L3", prerequisites: ["保存原图"], estimated_read_mins: 4, core_concepts: [],
      actionable_steps: [{ step_no: 1, action: tutorialAction }], verification_task: "上交两种入口的封面对照表",
    },
  };
  if (title === blog.title) return {
    ...envelope, item_type: "BLOG", evidence_quotes: [blogThesis],
    payload: {
      core_thesis: blogThesis, key_tradeoffs: [{ option_a: "合并观察", option_b: "拆分入口", verdict: "拆开可定位入口差异" }],
      counter_intuitive_points: [], applicable_scenarios: ["交叉流量分析"], limitations_or_bias: "缺乏独立对照",
    },
  };
  if (title !== study.title) throw new Error("Unexpected extraction fixture " + title);
  return {
    ...envelope, item_type: "CASE_STUDY", evidence_quotes: [...caseSteps, caseResult],
    payload: {
      background_context: "小红书公开课程报告的美护客户前后比较", tools_and_stack: ["创意优选", "自动优化"],
      quantified_metrics: [caseResult],
      workflow_steps: caseSteps.map((detail, i) => ({ phase: ["视频素材", "图文素材", "统一投放设置"][i], detail })),
      mermaid_diagram: "flowchart TD\nA[准备候选素材] --> B[视频抽帧]\nA --> C[上传封面]\nB --> D[开启自动优化]\nC --> D\nD --> E[对比投放结果]",
      adaptation_hint: "保存素材与投放条件再做独立复测。公开课程的观测结果适用于该案例。",
    },
  };
}

function searchResponse(query: string, includeDomains: string[] = []) {
  const url = (id: string) => "https://example.com/kengine-replay/" + id;
  const officialTutorial = "https://school.xiaohongshu.com/rule/detail/10133";
  const pages: Article[][] = [
    [{ ...tutorial, url: officialTutorial }, { ...tutorial, url: officialTutorial + "?utm_source=repost" }],
    [blog, old, ad, { ...ad, id: "ad-mirror" }],
    [study, { ...tutorial, id: "tutorial-mirror", title: "封面对照转载" }, interrupted],
    [rewrite],
  ];
  const index = queries.queries.findIndex(({ query_text }) => query.startsWith(query_text) || query.startsWith(`小红书 ${query_text}`));
  const results = (pages[index] ?? [tutorial, blog, study]).map((article) => ({
    url: article.url ?? url(article.id), title: article.title,
    content: article.body.slice(0, 200), raw_content: article.body,
  })).filter(article => !includeDomains.length || includeDomains.includes(new URL(article.url).hostname));
  return Response.json({ results });
}

async function providerFetch(input: RequestInfo | URL, options?: RequestInit): Promise<Response> {
  const request = new Request(input, options);
  const url = new URL(request.url);
  const body = await request.json() as {
    query: string; include_domains?: string[]; model: string; input: string; messages?: { content: string }[];
  };
  if (url.href === "https://api.tavily.com/search") return searchResponse(body.query, body.include_domains);
  if (url.origin !== "https://fixture.example.test") throw new Error("Unconfigured fixture endpoint " + url.origin);
  if (url.pathname === "/v1/embeddings") {
    const title = body.input.split("\n")[0];
    if (title === interrupted.title) return Response.json({ error: { message: "fixture unavailable" } }, { status: 503 });
    const axis = title === tutorial.title ? 0 : title === study.title ? 2 : title === old.title ? 3 : 1;
    return Response.json({ data: [{ embedding: [0, 1, 2, 3].map((index) => Number(index === axis)) }], usage: { prompt_tokens: 21 } });
  }
  if (url.pathname !== "/v1/chat/completions") throw new Error("Unconfigured fixture path " + url.pathname);
  const data = JSON.parse(body.messages![1].content);
  let output: unknown;
  if (body.model === "fixture-planner") output = "anchors" in data ? curriculum : queries;
  else if (body.model === "fixture-judge") {
    const title = data.document.title;
    const rejected = title === old.title;
    output = {
      item_type: title === tutorial.title ? "TUTORIAL" : title === study.title ? "CASE_STUDY" : "BLOG",
      scores: { ...strong, novelty: rejected ? 3 : 9 }, knowledge_delta: delta,
      limitation: title === study.title ? "公开案例未披露具体品牌与样本量" : null,
      reject_reason: rejected ? "现有账本已确认统一分母，原文未增加适用条件或反例" : null,
    };
  } else output = card(data.source.title);
  return Response.json({
    choices: [{ finish_reason: "stop", message: { content: JSON.stringify(output) } }],
    usage: { prompt_tokens: 122, completion_tokens: 46 },
  });
}

export async function replayHighNoise(outputDirectory: string): Promise<{ report: DigestData; path: string; anchorSearches: number; rawHits: number }> {
  const temporary = await mkdtemp(join(tmpdir(), "kengine-high-noise-"));
  const db = openDatabase(":memory:");
  const originalFetch = globalThis.fetch;
  globalThis.fetch = providerFetch;
  try {
    const repo = new Repository(db);
    const config = parseConfig({
      KENGINE_OUTPUT_DIR: outputDirectory,
      OPENAI_API_KEY: "fixture", OPENAI_BASE_URL: "https://fixture.example.test/v1",
      LLM_MODEL_PLANNER: "fixture-planner", LLM_MODEL_JUDGE: "fixture-judge", LLM_MODEL_EXTRACTOR: "fixture-extractor",
      EMBEDDING_MODEL: "fixture-embedding", TAVILY_API_KEY: "fixture", TAVILY_CNY_PER_1K_REQUESTS: "20",
      LLM_PLANNER_INPUT_CNY_PER_1M_TOKENS: "3", LLM_PLANNER_OUTPUT_CNY_PER_1M_TOKENS: "4",
      LLM_JUDGE_INPUT_CNY_PER_1M_TOKENS: "2", LLM_JUDGE_OUTPUT_CNY_PER_1M_TOKENS: "3",
      LLM_EXTRACTOR_INPUT_CNY_PER_1M_TOKENS: "2", LLM_EXTRACTOR_OUTPUT_CNY_PER_1M_TOKENS: "3",
      EMBEDDING_INPUT_CNY_PER_1M_TOKENS: "1",
      MAX_RESULTS_PER_DOMAIN: "20",
    });
    const anchorMeter = new Telemetry();
    const { topic, nodes, run: anchorRun } = await initializeCurriculum({
      name: "小红书起号与推广（离线回放）", domainType: "HIGH_NOISE_OPS", directory: temporary,
    }, {
      repo, telemetry: anchorMeter, adapters: [new TavilyAdapter(config, anchorMeter)],
      models: createModelGateway(config, anchorMeter, { fetch: providerFetch }), log: () => undefined,
    });
    const node = nodes.find(({ code }) => code === "L3-01")!;
    db.prepare("INSERT INTO known_claims (id, node_id, claim_text, confirmed_by_user) VALUES (?, ?, ?, 1)")
      .run("fixture-known", node.id, fixedClaim);
    const telemetry = new Telemetry();
    telemetry.notice("离线回放 · 搜索、模型响应及费用由测试夹具提供。案例数据引用小红书公开课程。");
    const run = await runDiscovery({ topic, node }, {
      repo, config, telemetry, blacklist: new Set(), log: () => undefined,
      models: createModelGateway(config, telemetry, { fetch: providerFetch }),
    }, [new TavilyAdapter(config, telemetry)], { limit: 10, incremental: false });
    const rawHits = repo.listSearchFrontiers(node.id).filter((frontier) => frontier.run_id === run.id)
      .reduce((total, frontier) => total + frontier.results_fetched, 0);
    const report = {
      topic, node, run, items: repo.listRunItems(run.id), nodeItemCount: repo.countNodeItems(node.id), attempts: repo.listRawAttempts(run.id),
      claims: repo.listCandidateClaims(run.id), deadLetters: repo.listDeadLetters(run.id),
    };
    const path = await writeDigest(config.outputDir, report);
    return { path, report, anchorSearches: anchorRun?.search_api_calls ?? 0, rawHits };
  } finally {
    globalThis.fetch = originalFetch;
    db.close();
    await rm(temporary, { recursive: true, force: true });
  }
}
