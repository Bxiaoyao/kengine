import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { parseConfig } from "../src/config.js";
import { openDatabase, Repository } from "../src/db/index.js";
import { ApiError, apiErrorResponse } from "../src/server/http.js";
import { registerStudyRoutes } from "../src/server/study.js";

const primaryEvidence = "开启对照回放之后，保留任务轨迹和可核对的结果日志。";

function fixture(...answers: string[]) {
  const database = openDatabase(":memory:");
  const repo = new Repository(database);
  const calls: { question: string; focus?: { quote: string; context: string }; [key: string]: unknown }[] = [];
  const fetch = vi.fn<typeof globalThis.fetch>(async (_url, init) => {
    calls.push(JSON.parse(JSON.parse(String(init?.body)).messages[1].content));
    const answer = answers.shift();
    if (answer === undefined) throw new Error("Test did not configure a response");
    return Response.json({ choices: [{ message: { content: JSON.stringify({ answer }) } }] });
  });
  const app = new Hono();
  app.onError((error, context) => {
    if (error instanceof ApiError) return apiErrorResponse(context, error);
    throw error;
  });
  const config = parseConfig({ OPENAI_API_KEY: "fixture-key", LLM_MODEL_EXTRACTOR: "extractor-fixture" });
  registerStudyRoutes(app, { repo, config, fetch });

  function seedTopic(name: string) {
    const topic = repo.createTopicWithNodes({ name, domain_type: "OPEN_TECH" }, [
      { code: "L2-01", stage: "L2", title: "评测", deliverable: "对比日志" },
    ]);
    const [node] = repo.listNodes(topic.id);
    const run = repo.startRun({ topic_id: topic.id, node_id: node.id });
    return { topic, node, run };
  }

  function seedItem(cache: ReturnType<typeof seedTopic>, name: string) {
    const { topic, node, run } = cache;
    const sourceUrl = `https://example.test/${topic.id}/${name}`;
    const source = repo.recordRawDocument({ run_id: run.id, node_id: node.id, canonical_url: sourceUrl,
      raw_markdown: `# 指南\n\n${primaryEvidence}`, funnel_status: "PASSED", source_adapter: "manual" });
    return repo.insertKnowledgeItem({
      topic_id: topic.id, node_id: node.id, raw_doc_id: source.document.id, raw_attempt_id: source.attempt.id, source_url: sourceUrl,
      envelope: {
        item_type: "BLOG", title: name, one_line_summary: "比较评测方式", knowledge_delta: "证据需可核对",
        evidence_quotes: [primaryEvidence], candidate_claims: ["同时保存任务轨迹和结果"],
        scores: { specificity: 8, novelty: 8, timeliness: 8, anti_ad: 8, total: 8 },
        payload: { core_thesis: "对照两种方式", key_tradeoffs: [], applicable_scenarios: [], counter_intuitive_points: [], limitations_or_bias: "示例仅覆盖本地回放" },
      },
    });
  }

  function ask(path: string, body: unknown) {
    return app.request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  }

  return { database, seedTopic, seedItem, app, ask, calls };
}

describe("grounded study routes", () => {
  it("uses the full source attempt and focused evidence and persists the companion exchange", async () => {
    const service = fixture("请保存原始日志用于核对结果。[1]");
    try {
      const scope = service.seedTopic("评测教程");
      const item = service.seedItem(scope, "回放记录");
      const path = `/api/items/${item.id}/companion`;
      const invalid = await service.ask(`${path}/chat`, { question: "应核对什么？", quote: "这行话没有出现在原文" });
      expect(invalid.status).toBe(422);
      expect(service.calls).toHaveLength(0);
      const response = await service.ask(`${path}/chat`, { question: "应核对什么？", quote: primaryEvidence });
      expect(response.status).toBe(200);
      const result = await response.json();
      expect(result.citations).toEqual([{ index: 1, itemId: item.id, title: item.title }]);
      expect(service.calls[0]).toMatchObject({
        focus: { quote: primaryEvidence, context: expect.stringContaining(primaryEvidence) },
        source: { markdown: expect.stringContaining(primaryEvidence), evidence_quotes: [primaryEvidence] },
      });
      const history = await (await service.app.request(`${path}/history`)).json();
      expect(history.messages).toEqual(result.messages);
      expect(history.messages.map(({ role }: { role: string }) => role)).toEqual(["user", "assistant"]);
    } finally {
      service.database.close();
    }
  });

  it("repairs unsupported citation numbering and returns server-derived references for selected items only", async () => {
    const service = fixture("这里应采用第三篇的做法。[3]", "前一篇强调日志。[1] 后一篇强调校准。[2]");
    try {
      const scope = service.seedTopic("评测对照");
      const first = service.seedItem(scope, "运行日志");
      const second = service.seedItem(scope, "评分校准");
      const foreign = service.seedItem(service.seedTopic("另一个主题"), "不应传给模型");
      const path = `/api/topics/${scope.topic.id}/synthesis`;
      const invalid = await service.ask(`${path}/chat`, { question: "比较方法", itemIds: [first.id, foreign.id] });
      expect(invalid.status).toBe(404);
      expect(service.calls).toHaveLength(0);
      const response = await service.ask(`${path}/chat`, { question: "比较方法", itemIds: [first.id, second.id] });
      expect(response.status).toBe(200);
      expect(service.calls).toHaveLength(2);
      const result = await response.json();
      expect(result.citations).toEqual([{ index: 1, itemId: first.id, title: first.title }, { index: 2, itemId: second.id, title: second.title }]);
      expect(service.calls[0].sources).toEqual([
        expect.objectContaining({ index: 1, itemId: first.id, evidence_quotes: [primaryEvidence], claims: expect.any(Array) }),
        expect.objectContaining({ index: 2, itemId: second.id, payload: expect.any(Object) }),
      ]);
      const history = await (await service.app.request(`${path}/history`)).json();
      expect(history.messages).toEqual(result.messages);
    } finally {
      service.database.close();
    }
  });

  it("does not store a partial exchange when both synthesis answers omit a required source", async () => {
    const service = fixture("只提第一篇。[1]", "还是没有第二篇。[1]");
    try {
      const scope = service.seedTopic("失败验收");
      const ids = [service.seedItem(scope, "来源甲").id, service.seedItem(scope, "来源乙").id];
      const path = `/api/topics/${scope.topic.id}/synthesis`;
      const response = await service.ask(`${path}/chat`, { question: "比较差异", itemIds: ids });
      expect(response.status).toBe(502);
      expect((await (await service.app.request(`${path}/history`)).json()).messages).toEqual([]);
    } finally {
      service.database.close();
    }
  });
});
