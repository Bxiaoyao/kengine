import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseConfig } from "../src/config.js";
import { openDatabase, Repository } from "../src/db/index.js";
import { createApp } from "../src/server/app.js";

const route = [{ code: "L1-01", stage: "L1" as const, title: "建立基线", deliverable: "提交基线文档" }];

function input(method: string, body: unknown): RequestInit {
  return { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
}

async function withApp(run: (app: ReturnType<typeof createApp>, repo: Repository) => Promise<void>) {
  const directory = mkdtempSync(join(tmpdir(), "kengine-p2-"));
  const db = openDatabase(":memory:");
  const repo = new Repository(db);
  const config = parseConfig({ KENGINE_OUTPUT_DIR: directory, KENGINE_DOMAIN_BLACKLIST_PATH: join(directory, "blacklist.json") });
  try {
    await run(createApp({ repo, config, now: () => new Date("2026-12-23T04:00:00.000Z") }), repo);
  } finally {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  }
}

async function revealToday(app: ReturnType<typeof createApp>) {
  const today = await (await app.request("/api/discoveries/today")).json();
  const discovery = today.discovery;
  const revealed = await app.request("/api/practice/attempts", input("POST", {
    idempotencyKey: "p2-first-answer", discoveryId: discovery.id, version: discovery.version,
    kind: "FIRST", firstAnswer: "先看依据再判断",
  }));
  expect(revealed.status).toBe(201);
  const body = await revealed.json();
  return body.today.discovery as { id: string; version: number; title: string; sources: Array<{ title: string; locator?: string }>; boundary: string };
}

describe("P2 interest to work", () => {
  it("starts three short tasks only after reveal and keeps the first answers", async () => {
    await withApp(async (app) => {
      const today = await (await app.request("/api/discoveries/today")).json();
      const blocked = await app.request("/api/tracks", input("POST", { discoveryId: today.discovery.id, version: today.discovery.version }));
      expect(blocked.status).toBe(409);

      const discovery = await revealToday(app);
      const started = await app.request("/api/tracks", input("POST", { discoveryId: discovery.id, version: discovery.version }));
      expect(started.status).toBe(201);
      const track = await started.json();
      expect(track.tasks).toHaveLength(3);
      expect(track.tasks.map((task: { prompt: string }) => task.prompt).join(" ")).toMatch(/出处|边界|判断/);

      const locator = discovery.sources[0]?.locator ?? discovery.sources[0]?.title ?? "";
      const saved = await app.request(`/api/tracks/${track.track.id}/tasks/1`, input("POST", { firstAnswer: locator }));
      expect(saved.status).toBe(200);
      const again = await app.request(`/api/tracks/${track.track.id}/tasks/1`, input("POST", { firstAnswer: "被改写的出处" }));
      expect((await again.json()).tasks[0].first_answer).toBe(locator);
    });
  });

  it("lets the user stop midway without completing a route node", async () => {
    await withApp(async (app, repo) => {
      const topic = repo.createTopicWithNodes({ name: "P2 主题", domain_type: "OPEN_TECH" }, route);
      const node = repo.listNodes(topic.id)[0]!;
      const discovery = await revealToday(app);
      const track = await (await app.request("/api/tracks", input("POST", { discoveryId: discovery.id, version: discovery.version }))).json();
      const locator = discovery.sources[0]?.locator ?? discovery.sources[0]?.title ?? "";
      await app.request(`/api/tracks/${track.track.id}/tasks/1`, input("POST", { firstAnswer: locator }));
      await app.request(`/api/tracks/${track.track.id}/tasks/1/verify`, input("POST", { verdict: "independent" }));
      const stopped = await app.request(`/api/tracks/${track.track.id}/stop`, input("POST", { explanation: "先停在出处核对。" }));
      expect(stopped.status).toBe(200);
      const body = await stopped.json();
      expect(body.track.status).toBe("stopped");
      expect(body.track.outcome).toBe("先停在出处核对。");
      expect(body.tasks[0].first_answer).toBe(locator);
      expect(repo.getNode(topic.id, node.id)?.status).not.toBe("mastered");
    });
  });

  it("previews attach, writes a note, and leaves node status unchanged", async () => {
    await withApp(async (app, repo) => {
      const topic = repo.createTopicWithNodes({ name: "挂接主题", domain_type: "OPEN_TECH" }, route);
      const node = repo.listNodes(topic.id)[0]!;
      const before = node.status;
      const discovery = await revealToday(app);
      const track = await (await app.request("/api/tracks", input("POST", { discoveryId: discovery.id, version: discovery.version }))).json();
      const previewed = await app.request(`/api/tracks/${track.track.id}/attach-preview`, input("POST", { topicId: topic.id, nodeId: node.id }));
      expect(previewed.status).toBe(201);
      const preview = (await previewed.json()).preview;
      expect(preview.summary).toMatch(/不会提交节点成果/);
      expect(repo.getLearningRoadmap(topic.id)?.entries ?? []).toEqual([]);

      const applied = await app.request(`/api/tracks/${track.track.id}/attach`, input("POST", { previewId: preview.id }));
      expect(applied.status).toBe(200);
      const result = await applied.json();
      expect(result.node_status).toBe(before);
      expect(repo.getNode(topic.id, node.id)?.status).toBe(before);
      expect(repo.getLearningRoadmap(topic.id)?.entries).toEqual([
        expect.objectContaining({ kind: "note", text: expect.stringContaining(discovery.title) }),
      ]);

      const replay = await app.request(`/api/tracks/${track.track.id}/attach`, input("POST", { previewId: preview.id }));
      expect(replay.status).toBe(200);
      expect(repo.getLearningRoadmap(topic.id)?.entries).toHaveLength(1);
    });
  });

  it("lists explain, made and stuck items and exports markdown with sources", async () => {
    await withApp(async (app) => {
      const discovery = await revealToday(app);
      const track = await (await app.request("/api/tracks", input("POST", { discoveryId: discovery.id, version: discovery.version }))).json();
      const locator = discovery.sources[0]?.locator ?? discovery.sources[0]?.title ?? "";
      await app.request(`/api/tracks/${track.track.id}/tasks/1`, input("POST", { firstAnswer: locator }));
      await app.request(`/api/tracks/${track.track.id}/tasks/1/verify`, input("POST", { verdict: "independent" }));
      await app.request(`/api/tracks/${track.track.id}/tasks/2`, input("POST", { firstAnswer: discovery.boundary }));
      await app.request(`/api/tracks/${track.track.id}/tasks/2/verify`, input("POST", { verdict: "independent" }));
      const judgment = "这段依据只说明当前例子，不能直接推广到所有样本。";
      await app.request(`/api/tracks/${track.track.id}/tasks/3`, input("POST", { firstAnswer: judgment }));
      await app.request(`/api/tracks/${track.track.id}/tasks/3/verify`, input("POST", { verdict: "independent" }));

      const review = await (await app.request("/api/review")).json();
      expect(review.can_explain).toEqual([expect.objectContaining({ title: discovery.title, text: judgment })]);
      expect(review.made).toEqual([expect.objectContaining({ title: discovery.title, text: judgment })]);
      expect(review.can_explain[0].sources[0].title).toBe(discovery.sources[0]?.title);

      const exported = await app.request("/api/review/export");
      expect(exported.status).toBe(200);
      expect(exported.headers.get("content-type")).toMatch(/markdown/);
      const markdown = await exported.text();
      expect(markdown).toContain("# 学习记录");
      expect(markdown).toContain(judgment);
      expect(markdown).toContain(discovery.sources[0]?.title ?? "");
    });
  });
});
