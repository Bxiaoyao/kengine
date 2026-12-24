import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseConfig } from "../src/config.js";
import { openDatabase, Repository } from "../src/db/index.js";
import { createApp } from "../src/server/app.js";

function input(method: string, body: unknown): RequestInit {
  return { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
}

describe("practice follow-ups", () => {
  it("schedules a next-day recall and a seven-day retest, then defers or cancels without completing a node", async () => {
    const directory = mkdtempSync(join(tmpdir(), "kengine-followup-"));
    const db = openDatabase(":memory:");
    const repo = new Repository(db);
    let current = new Date("2026-12-23T04:00:00.000Z");
    const config = parseConfig({ KENGINE_OUTPUT_DIR: directory });
    const app = createApp({ repo, config, now: () => current });
    const topic = repo.createTopicWithNodes({ name: "复习主题", domain_type: "OPEN_TECH" }, [
      { code: "L1-01", stage: "L1", title: "建立基线", deliverable: "提交基线文档" },
    ]);
    const node = repo.listNodes(topic.id)[0]!;
    try {
      const today = await (await app.request("/api/discoveries/today")).json();
      await app.request("/api/practice/attempts", input("POST", {
        idempotencyKey: "follow-first", discoveryId: today.discovery.id, version: today.discovery.version,
        kind: "FIRST", firstAnswer: "先写下第一次判断", scheduleRetest: true,
      }));
      const scheduled = await (await app.request("/api/discoveries/today")).json();
      expect(scheduled.due_recalls).toEqual([]);
      expect(scheduled.due_retests).toEqual([]);
      expect(scheduled.first_attempt.recall_due_at).toBe("2026-12-23T16:00:00.000Z");
      expect(scheduled.first_attempt.due_at).toBe("2026-12-29T16:00:00.000Z");

      const early = await app.request("/api/practice/attempts", input("POST", {
        idempotencyKey: "follow-early", discoveryId: today.discovery.id, version: today.discovery.version,
        kind: "RECALL", firstAnswer: "提前说一遍",
      }));
      expect(early.status).toBe(409);

      current = new Date("2026-12-24T04:00:00.000Z");
      const due = await (await app.request("/api/discoveries/today")).json();
      expect(due.due_recalls).toHaveLength(1);
      expect(due.due_recalls[0].prompt).toBe(today.discovery.prompt);
      const saved = await app.request("/api/practice/attempts", input("POST", {
        idempotencyKey: "follow-recall", discoveryId: today.discovery.id, version: today.discovery.version,
        kind: "RECALL", firstAnswer: "换一种说法还能讲清边界",
      }));
      expect(saved.status).toBe(201);
      expect(repo.getNode(topic.id, node.id)?.status).not.toBe("mastered");

      current = new Date("2026-12-30T04:00:00.000Z");
      const retestDue = await (await app.request("/api/discoveries/today")).json();
      expect(retestDue.due_retests).toHaveLength(1);
      const deferred = await app.request("/api/practice/followups", input("POST", {
        discoveryId: today.discovery.id, version: today.discovery.version, kind: "RETEST", action: "defer",
      }));
      expect(deferred.status).toBe(200);
      expect((await deferred.json()).today.due_retests).toEqual([]);
      const cancelled = await app.request("/api/practice/followups", input("POST", {
        discoveryId: today.discovery.id, version: today.discovery.version, kind: "RETEST", action: "cancel",
      }));
      expect(cancelled.status).toBe(200);
      current = new Date("2026-12-31T04:00:00.000Z");
      expect((await (await app.request("/api/discoveries/today")).json()).due_retests).toEqual([]);
    } finally {
      db.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("shows at most two due practices on the same day", async () => {
    const directory = mkdtempSync(join(tmpdir(), "kengine-followup-cap-"));
    const db = openDatabase(":memory:");
    const repo = new Repository(db);
    const now = new Date("2026-12-23T04:00:00.000Z");
    const config = parseConfig({ KENGINE_OUTPUT_DIR: directory });
    const app = createApp({ repo, config, now: () => now });
    try {
      const today = await (await app.request("/api/discoveries/today")).json();
      const first = today.discovery;
      await app.request("/api/practice/attempts", input("POST", {
        idempotencyKey: "cap-first", discoveryId: first.id, version: first.version,
        kind: "FIRST", firstAnswer: "第一题", scheduleRetest: true,
      }));
      const alternates = today.alternates.slice(0, 2);
      for (const [index, item] of alternates.entries()) {
        await app.request("/api/practice/attempts", input("POST", {
          idempotencyKey: `cap-alt-${index}`, discoveryId: item.id, version: 1,
          kind: "FIRST", firstAnswer: "另一题", scheduleRetest: true,
        }));
      }
      db.prepare("UPDATE practice_attempts SET due_at = ?, recall_due_at = ?").run("2026-12-23T00:00:00.000Z", "2026-12-23T00:00:00.000Z");
      const due = await (await app.request("/api/discoveries/today")).json();
      expect((due.due_recalls?.length ?? 0) + due.due_retests.length).toBeLessThanOrEqual(2);
      expect(due.practice_waiting).toBeGreaterThan(0);
    } finally {
      db.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
