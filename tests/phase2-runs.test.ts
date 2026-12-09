import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { parseConfig } from "../src/config.js";
import { openDatabase, Repository } from "../src/db/index.js";
import { createApp } from "../src/server/app.js";
import { Telemetry } from "../src/telemetry.js";

const acceptedTitle = "评测回放方案";
const rejectedTitle = "待捞回资料";
const acceptedQuote = "固定测试集并记录回放环境，可以区分工具变化和输入变化。";
const rejectedQuote = "打印页面时单独核对页眉页脚，给每一种布局保留可复核样本。";
const acceptedBody = `${acceptedQuote}\n\n${"保留调用轨迹和最终状态，在相同环境中重跑以定位任务回退。".repeat(300)}\n\n正文末尾保留完整的阅读校验标记。`;
const rejectedBody = `${rejectedQuote}\n\n${"检查纸张尺寸、分页和页码；在窄版页面沿用同一行高，并记录渲染差异。".repeat(16)}`;
const scores = { specificity: 9, novelty: 8, timeliness: 8, anti_ad: 9 };

function post(app: Hono, path: string, body: unknown): Promise<Response> {
  return Promise.resolve(app.request(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }));
}

function readEvents(text: string) {
  return text.replace(/\r\n/gu, "\n").trim().split("\n\n").map((message) => {
    const event = message.match(/^event: ?(.+)$/mu)?.[1];
    const data = message.match(/^data: ?(.+)$/mu)?.[1];
    return { event, data: JSON.parse(data ?? "null") };
  });
}

async function workspace() {
  const folder = await mkdtemp(join(tmpdir(), "kengine-phase2-api-"));
  const db = openDatabase(":memory:");
  const repo = new Repository(db);
  const topic = repo.createTopicWithNodes({ name: "本地评测工作台", domain_type: "OPEN_TECH" }, [
    { code: "L3-01", stage: "L3", title: "评测验证", deliverable: "提交可重跑的对照记录" },
  ]);
  const [node] = repo.listNodes(topic.id);
  const config = parseConfig({
    OPENAI_BASE_URL: "https://model.test/v1", OPENAI_API_KEY: "fixture-api-key",
    LLM_MODEL_PLANNER: "plan", LLM_MODEL_JUDGE: "judge", LLM_MODEL_EXTRACTOR: "extract",
    LLM_JUDGE_INPUT_CNY_PER_1M_TOKENS: "2", LLM_JUDGE_OUTPUT_CNY_PER_1M_TOKENS: "4",
    LLM_EXTRACTOR_INPUT_CNY_PER_1M_TOKENS: "2", LLM_EXTRACTOR_OUTPUT_CNY_PER_1M_TOKENS: "4",
    LLM_PLANNER_INPUT_CNY_PER_1M_TOKENS: "2", LLM_PLANNER_OUTPUT_CNY_PER_1M_TOKENS: "4",
    EMBEDDING_MODEL: "local", TAVILY_API_KEY: "search-fixture", TAVILY_CNY_PER_1K_REQUESTS: "1",
    KENGINE_DOMAIN_BLACKLIST_PATH: join(folder, "blacklist.json"), KENGINE_OUTPUT_DIR: folder,
  });
  const modelCalls: Array<{ model: string; judgment?: unknown }> = [];
  const modelFetch = vi.fn<typeof fetch>(async (input, init) => {
    const request = new Request(input, init);
    if (new URL(request.url).hostname !== "model.test") throw new Error("Unexpected model endpoint");
    const { model, messages } = await request.json() as { model: string; messages: Array<{ content: string }> };
    const content = JSON.parse(messages[1].content);
    modelCalls.push({ model, judgment: content.judgment });
    let output: unknown;
    if (model === "plan") {
      output = { queries: [
        { intent_type: "TUTORIAL", query_text: "回放评测教程" },
        { intent_type: "BLOG", query_text: "工具轨迹观察" },
        { intent_type: "CASE_STUDY", query_text: "回归对照案例" },
        { intent_type: "BLOG", query_text: "固定输入对比" },
      ] };
    } else if (model === "judge") {
      const rejected = content.document.title === rejectedTitle;
      output = {
        item_type: "BLOG", knowledge_delta: "固定条件可以验证变更原因。", limitation: null,
        scores: rejected ? { ...scores, novelty: 3 } : scores, reject_reason: rejected ? "认知增量不足" : null,
      };
    } else if (model === "extract") {
      const quote = content.source.title === rejectedTitle ? rejectedQuote : acceptedQuote;
      output = {
        item_type: "BLOG", title: content.source.title, one_line_summary: "固定条件后对照结果。",
        knowledge_delta: "将观察窗口固定为可复核的条件。", candidate_claims: ["固定条件后对照结果。", "独立记录观测项。"],
        scores: { ...scores, total: 9 }, evidence_quotes: [quote],
        payload: { core_thesis: quote, key_tradeoffs: [], counter_intuitive_points: [],
          applicable_scenarios: ["可在相同条件下重跑的工作流"], limitations_or_bias: "只使用原文描述的条件。" },
      };
    } else throw new Error(`Unknown test model ${model}`);
    return Response.json({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify(output) } }],
      usage: { prompt_tokens: 100, completion_tokens: 50 } });
  });
  const app = createApp({ repo, config, fetch: modelFetch });
  return { app, repo, topic, node, modelCalls, close: async () => { db.close(); await rm(folder, { recursive: true, force: true }); } };
}

describe("Phase 2 real pipeline routes", () => {
  it("streams a clip through the shared pipeline and serves the full original text", async () => {
    const { app, repo, topic, node, close } = await workspace();
    try {
      const response = await post(app, `/api/topics/${topic.id}/clip/stream`, {
        nodeId: node.id, title: acceptedTitle, content: acceptedBody, publishedAt: "2026-01-09",
      });
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain("text/event-stream");
      const reader = response.body!.getReader();
      const decoder = new TextDecoder();
      const first = await reader.read();
      const firstChunk = decoder.decode(first.value, { stream: true });
      expect(firstChunk).toContain('"stage":"queued"');
      let text = firstChunk;
      for (let next = await reader.read(); !next.done; next = await reader.read()) {
        text += decoder.decode(next.value, { stream: true });
      }
      text += decoder.decode();
      const events = readEvents(text);
      const stages = events.filter(({ event, data }) => event === "stage" && data.state === "started").map(({ data }) => data.stage);
      expect(stages).toEqual(["queued", "stage2_fetch", "stage3_l0_l1", "stage3_l2_embedding", "stage3_l2_fold", "stage3_l3", "stage4"]);
      const result = events.at(-1);
      expect(result).toMatchObject({ event: "result", data: {
        progress: 100, cost_cny: expect.any(Number), run: { total_passed: 1, kind: "clip" },
        funnel: { raw_search_hits: null, selected_candidates: 1, acquired_bodies: 1, knowledge_cards: 1, matched_anchors: null },
      } });
      const [card] = result!.data.items;
      expect(repo.getRawAttempt(card.raw_attempt_id)?.raw_markdown).toBe(acceptedBody);
      const detail = await app.request(`/api/items/${card.id}`);
      expect(detail.status).toBe(200);
      expect(await detail.json()).toMatchObject({ raw_markdown: acceptedBody });
    } finally { await close(); }
  });

  it("runs radar against its providers and a rejected document can be rescued without another L3 call", async () => {
    const { app, repo, topic, node, modelCalls, close } = await workspace();
    const search = vi.fn<typeof fetch>(async (url) => {
      expect(String(url)).toBe("https://api.tavily.com/search");
      return Response.json({ results: [{ url: "https://source.example/article", title: rejectedTitle,
        content: rejectedQuote, raw_content: rejectedBody }] });
    });
    vi.stubGlobal("fetch", search);
    try {
      const response = await post(app, `/api/topics/${topic.id}/radar/stream`, {
        nodeId: node.id, limit: 5, incremental: true, adapters: ["tavily"],
      });
      const events = readEvents(await response.text());
      expect(events.filter(({ event }) => event === "stage").map(({ data }) => data.stage))
        .toEqual(expect.arrayContaining(["stage1", "stage2_search", "stage3_l3"]));
      const result = events.at(-1);
      expect(result).toMatchObject({ event: "result", data: {
        run: { kind: "radar", total_fetched: 1, total_passed: 0, search_api_calls: 4,
          node: { title: node.title, code: node.code, archived: false } },
        funnel: { raw_search_hits: 4, selected_candidates: 1, acquired_bodies: 1, knowledge_cards: 0, matched_anchors: null },
        attempts: [{ funnel_status: "REJECT_L3_LOW_DELTA", reject_reason: expect.stringContaining("认知增量"), can_rescue: true }],
      } });
      expect(search).toHaveBeenCalledTimes(4);
      const [source] = result!.data.attempts;
      expect(source).not.toHaveProperty("raw_markdown");
      const rescue = await post(app, `/api/audit/${source.raw_doc_id}/rescue?attemptId=${source.id}`, {});
      expect(rescue.status).toBe(201);
      const saved = await rescue.json() as { item: { id: string; raw_attempt_id: number; scores: { total: number } }; run: { id: string } };
      expect(saved.item.scores.total).toBe(8.5);
      expect(modelCalls).toEqual([{ model: "plan", judgment: undefined }, { model: "judge", judgment: undefined }, { model: "extract", judgment: null }]);
      expect(repo.getRawAttempt(saved.item.raw_attempt_id)).toMatchObject({ funnel_status: "PASSED", raw_markdown: rejectedBody });
      const audit = await app.request(`/api/runs/${result!.data.run.id}/audit`);
      expect(await audit.json()).toMatchObject({ attempts: [{ funnel_status: "REJECT_L3_LOW_DELTA", can_rescue: false, rescued_item_id: saved.item.id }] });
      const repeated = await post(app, `/api/audit/${source.raw_doc_id}/rescue`, {});
      expect(await repeated.json()).toMatchObject({ reused: true, item: { id: saved.item.id } });
      const rescueAudit = await app.request(`/api/runs/${saved.run.id}/audit`);
      expect(await rescueAudit.json()).toMatchObject({
        run: { kind: "rescue" },
        funnel: { selected_candidates: null, acquired_bodies: null, reused_bodies: 1, knowledge_cards: 1 },
      });
      repo.replaceCurriculum(topic.id, []);
      const history = await app.request(`/api/topics/${topic.id}/runs`);
      expect(await history.json()).toMatchObject({
        runs: [
          { id: saved.run.id, kind: "rescue", node: { title: node.title, archived: true } },
          { id: result!.data.run.id, kind: "radar", node: { title: node.title, archived: true } },
        ],
      });
    } finally {
      vi.unstubAllGlobals();
      await close();
    }
  });

  it("keeps provider failures distinct from search hits in audit and SSE", async () => {
    const { app, topic, node, close } = await workspace();
    vi.stubGlobal("fetch", vi.fn<typeof fetch>(async () => Response.json({}, { status: 429 })));
    try {
      const response = await post(app, `/api/topics/${topic.id}/radar/stream`, {
        nodeId: node.id, limit: 5, adapters: ["tavily"],
      });
      const failure = readEvents(await response.text()).at(-1);
      expect(failure).toMatchObject({ event: "error", data: {
        stage: "stage1_discovery", run: { kind: "radar" },
        funnel: { raw_search_hits: 0, selected_candidates: 0, acquired_bodies: 0, knowledge_cards: 0 },
        queries: Array.from({ length: 4 }, () => ({
          adapter_name: "tavily", results_fetched: 0, failure_reason: expect.stringContaining("429"),
        })),
      } });
      const audit = await app.request(`/api/runs/${failure!.data.run.id}/audit`);
      expect(await audit.json()).toMatchObject({
        queries: failure!.data.queries,
        deadLetters: [{ raw_attempt_id: null, stage: "stage1_discovery" }],
      });
    } finally {
      vi.unstubAllGlobals();
      await close();
    }
  });

  it("separates Stage 0 anchor counts and keeps raw model output out of the audit", async () => {
    const { app, repo, topic, close } = await workspace();
    try {
      const build = repo.startRun({ topic_id: topic.id });
      repo.finishRun(build.id, { ...new Telemetry().totals(12, 4), stage_timings_ms: { "stage0.search": 60 } });
      const preview = repo.startRun({ topic_id: topic.id }, ["路线预览"]);
      repo.finishRun(preview.id, {
        ...new Telemetry().totals(8, 2), stage_timings_ms: { "stage0.preview.search": 12 }, notices: ["路线预览"],
      });
      repo.addDeadLetter({
        run_id: preview.id, stage: "stage0.preview.curriculum", error: "模型输出无效", response_text: "原始模型输出",
      });
      const unknown = repo.startRun({ topic_id: topic.id });
      const history = await app.request(`/api/topics/${topic.id}/runs`);
      expect(await history.json()).toMatchObject({
        runs: [{ id: unknown.id, kind: "unknown" }, { id: preview.id, kind: "route_preview" }, { id: build.id, kind: "route_build" }],
      });
      const response = await app.request(`/api/runs/${preview.id}/audit`);
      const audit = await response.json();
      expect(audit).toMatchObject({
        funnel: { raw_search_hits: 8, matched_anchors: 2, selected_candidates: null, acquired_bodies: null, knowledge_cards: null },
        deadLetters: [{ stage: "stage0.preview.curriculum", error: "模型输出无效" }],
      });
      expect(audit.deadLetters[0]).not.toHaveProperty("response_text");
    } finally { await close(); }
  });
});
