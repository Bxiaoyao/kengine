import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseConfig } from "../src/config.js";
import { openDatabase, Repository } from "../src/db/index.js";
import type { KnowledgeEnvelope } from "../src/schemas/index.js";
import { createApp } from "../src/server/app.js";

const route = [{ code: "L1-01", stage: "L1" as const, title: "建立基线", deliverable: "提交基线文档" }];
const envelope: KnowledgeEnvelope = {
  item_type: "BLOG", title: "基准结果", one_line_summary: "对照实验", knowledge_delta: "固定样本",
  candidate_claims: ["保留控制条件"], evidence_quotes: ["完整正文"],
  scores: { total: 8, anti_ad: 9, specificity: 8, novelty: 7, timeliness: 8 },
  payload: { core_thesis: "维护对照", key_tradeoffs: [], counter_intuitive_points: [], applicable_scenarios: [], limitations_or_bias: "输入固定" },
};

function input(method: string, body: unknown): RequestInit {
  return { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
}

async function withApp(now: Date, run: (app: ReturnType<typeof createApp>, repo: Repository) => Promise<void>) {
  const directory = mkdtempSync(join(tmpdir(), "kengine-discovery-"));
  const db = openDatabase(":memory:");
  const repo = new Repository(db);
  const config = parseConfig({ KENGINE_OUTPUT_DIR: directory, KENGINE_DOMAIN_BLACKLIST_PATH: join(directory, "blacklist.json") });
  try {
    await run(createApp({ repo, config, now: () => now }), repo);
  } finally {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  }
}

describe("discovery P0 API", () => {
  it("reports whether discovery pages are enabled", async () => {
    await withApp(new Date("2026-12-23T04:00:00.000Z"), async (app) => {
      expect(await (await app.request("/api/topics")).json()).toMatchObject({ discoveryEnabled: true });
    });
    const directory = mkdtempSync(join(tmpdir(), "kengine-discovery-off-"));
    const db = openDatabase(":memory:");
    const repo = new Repository(db);
    const config = parseConfig({ KENGINE_OUTPUT_DIR: directory, KENGINE_DISCOVERY: "false" });
    try {
      const app = createApp({ repo, config, now: () => new Date("2026-12-23T04:00:00.000Z") });
      expect(await (await app.request("/api/topics")).json()).toMatchObject({ discoveryEnabled: false });
    } finally {
      db.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("serves a local question without keys and keeps the same batch on refresh", async () => {
    await withApp(new Date("2026-12-23T04:00:00.000Z"), async (app) => {
      const first = await app.request("/api/discoveries/today");
      expect(first.status).toBe(200);
      const today = await first.json();
      expect(today.discovery).toMatchObject({ id: expect.any(String), title: expect.any(String) });
      expect(today.discovery).not.toHaveProperty("explanation");
      expect(today.revealed).toBe(false);
      const again = await (await app.request("/api/discoveries/today")).json();
      expect(again.discovery.id).toBe(today.discovery.id);
    });
  });

  it("stores the first answer, undoes feedback, and schedules a retest seven days later", async () => {
    let current = new Date("2026-12-23T04:00:00.000Z");
    const directory = mkdtempSync(join(tmpdir(), "kengine-discovery-"));
    const db = openDatabase(":memory:");
    const repo = new Repository(db);
    const config = parseConfig({ KENGINE_OUTPUT_DIR: directory });
    const app = createApp({ repo, config, now: () => current });
    try {
      const today = await (await app.request("/api/discoveries/today")).json();
      const discovery = today.discovery;
      const answered = await app.request("/api/practice/attempts", input("POST", {
        idempotencyKey: "first-answer-1", discoveryId: discovery.id, version: discovery.version,
        kind: "FIRST", firstAnswer: "不一定，要先看构成",
      }));
      expect(answered.status).toBe(201);
      const revealed = await answered.json();
      expect(revealed.today.revealed).toBe(true);
      expect(revealed.today.discovery.explanation).toEqual(expect.any(String));
      expect(revealed.today.first_attempt.first_answer).toBe("不一定，要先看构成");

      const replay = await app.request("/api/practice/attempts", input("POST", {
        idempotencyKey: "first-answer-1", discoveryId: discovery.id, version: discovery.version,
        kind: "FIRST", firstAnswer: "被改写的答案",
      }));
      expect((await replay.json()).today.first_attempt.first_answer).toBe("不一定，要先看构成");

      await app.request(`/api/discoveries/${discovery.id}/events`, input("POST", {
        idempotencyKey: "feedback-known", version: discovery.version, type: "known",
      }));
      const undone = await app.request(`/api/discoveries/${discovery.id}/events`, input("POST", {
        idempotencyKey: "feedback-undo", version: discovery.version, type: "undo",
      }));
      expect((await undone.json()).today.last_feedback).toBeNull();

      await app.request("/api/practice/attempts", input("POST", {
        idempotencyKey: "schedule-retest", discoveryId: discovery.id, version: discovery.version,
        kind: "FIRST", firstAnswer: "不一定，要先看构成", scheduleRetest: true,
      }));
      const early = await app.request("/api/practice/attempts", input("POST", {
        idempotencyKey: "early-retest", discoveryId: discovery.id, version: discovery.version,
        kind: "RETEST", firstAnswer: "提前练习",
      }));
      expect(early.status).toBe(409);

      current = new Date("2026-12-30T04:00:00.000Z");
      const due = await (await app.request("/api/discoveries/today")).json();
      expect(due.due_retests).toEqual([expect.objectContaining({ discovery: expect.objectContaining({ id: discovery.id }) })]);
      const retest = await app.request("/api/practice/attempts", input("POST", {
        idempotencyKey: "retest-answer", discoveryId: discovery.id, version: discovery.version,
        kind: "RETEST", firstAnswer: "先看样本量和通过率",
      }));
      expect(retest.status).toBe(201);
      expect(repo.discoveries.getAttempt(discovery.id, discovery.version, "FIRST")?.first_answer).toBe("不一定，要先看构成");
    } finally {
      db.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("looks up a local question without saving it until the user keeps it", async () => {
    await withApp(new Date("2026-12-23T04:00:00.000Z"), async (app, repo) => {
      const lookup = await app.request("/api/questions", input("POST", { question: "测试效应", save: false }));
      expect(lookup.status).toBe(200);
      expect((await lookup.json()).hits).toEqual([]);
      expect(repo.discoveries.listQuestions()).toEqual([]);
      const saved = await app.request("/api/questions", input("POST", { question: "测试效应", save: true }));
      expect(saved.status).toBe(201);
      expect(repo.discoveries.listQuestions()).toEqual([expect.objectContaining({ question: "测试效应", status: "saved" })]);
      const again = await app.request("/api/questions", input("POST", { question: "测试效应", save: true }));
      expect(again.status).toBe(201);
      expect(repo.discoveries.listQuestions()).toHaveLength(1);
    });
  });

  it("marks an article read without confirming claims or completing the node", async () => {
    await withApp(new Date("2026-12-23T04:00:00.000Z"), async (app, repo) => {
      const topic = repo.createTopicWithNodes({ name: "系统评测", domain_type: "OPEN_TECH" }, route);
      const node = repo.listNodes(topic.id)[0]!;
      const run = repo.startRun({ topic_id: topic.id, node_id: node.id });
      const source = repo.recordRawDocument({
        run_id: run.id, node_id: node.id, canonical_url: "https://example.test/article",
        raw_markdown: "完整正文", funnel_status: "PASSED",
      });
      const item = repo.insertKnowledgeItem({
        topic_id: topic.id, node_id: node.id, raw_doc_id: source.document.id, raw_attempt_id: source.attempt.id,
        source_url: source.document.canonical_url, envelope,
      });
      repo.finishRun(run.id, { total_fetched: 1, total_passed: 1, search_api_calls: 0, prompt_tokens: 0, completion_tokens: 0, estimated_cost_cny: 0, duration_ms: 10 });
      const marked = await app.request(`/api/items/${item.id}/read`, input("PATCH", { read: true }));
      expect(marked.status).toBe(200);
      expect((await marked.json()).item).toMatchObject({ id: item.id, is_read: true });
      expect(repo.listConfirmedClaims(node.id)).toEqual([]);
      expect(repo.getNode(topic.id, "L1-01")?.status).toBe("active");
    });
  });
});
