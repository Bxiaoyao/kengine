import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseConfig } from "../src/config.js";
import { openDatabase, Repository } from "../src/db/index.js";
import { trialDiscoveries } from "../src/pipeline/explore/catalog.js";
import { describeExplore, runExplore } from "../src/pipeline/explore/external.js";
import { loadToday } from "../src/pipeline/explore/today.js";
import type { RawCandidate } from "../src/schemas/index.js";
import type { SearchInput } from "../src/search/adapters.js";
import { createApp } from "../src/server/app.js";

const now = new Date("2026-12-24T04:00:00.000Z");
const quote = "同步自转让月球在绕地一周的同时自转一周，因此始终以同一面朝向地球。";
const markdown = `${quote}${"这段公开说明用来满足正文长度，并保留可定位原句。".repeat(20)}`;

function configFor(directory: string, extra: NodeJS.ProcessEnv = {}) {
  return parseConfig({
    KENGINE_OUTPUT_DIR: directory,
    KENGINE_DOMAIN_BLACKLIST_PATH: join(directory, "blacklist.json"),
    TAVILY_API_KEY: "test-key",
    TAVILY_CNY_PER_1K_REQUESTS: "2",
    JINA_READER_ENABLED: "false",
    ...extra,
  });
}

function prepareSupply(repo: Repository) {
  const today = loadToday(repo, now);
  const discovery = today.discovery!;
  repo.discoveries.addEvent({
    idempotency_key: "useful-explore-gate",
    batch_day: today.day,
    discovery_id: discovery.id,
    discovery_version: discovery.version,
    event_type: "useful",
  });
  let offset = 1;
  for (const item of trialDiscoveries) {
    if (repo.discoveries.listBatches().length >= 5) break;
    if (repo.discoveries.listBatches().some((batch) => batch.discovery_id === item.id)) continue;
    repo.discoveries.saveBatch({
      batch_day: `2026-11-${String(offset).padStart(2, "0")}`,
      discovery_id: item.id,
      discovery_version: item.version,
      reason: "测试占位",
    });
    offset += 1;
  }
}

describe("external exploration", () => {
  it("keeps opening today local and refuses paid search until supply is low and trial looks valuable", async () => {
    const directory = mkdtempSync(join(tmpdir(), "kengine-explore-"));
    const db = openDatabase(":memory:");
    const repo = new Repository(db);
    const config = configFor(directory);
    let searches = 0;
    const app = createApp({
      repo, config, now: () => now,
      explore: {
        search: async () => { searches += 1; throw new Error("不应检索"); },
        acquire: async () => ({ ok: false, reason: "不应抓取" }),
      },
    });
    try {
      const today = await (await app.request("/api/discoveries/today")).json();
      expect(today.explore.allowed).toBe(false);
      expect(today.explore.reason).toMatch(/试学|本地还有/);
      expect(searches).toBe(0);
      expect(repo.discoveries.listExploreRuns()).toEqual([]);
      const blocked = await (await app.request("/api/discoveries/explore", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({}),
      })).json();
      expect(blocked.status).toBe("blocked");
      expect(searches).toBe(0);
    } finally {
      db.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("searches public angles with anyTime, caches bodies, and leaves route frontiers untouched", async () => {
    const db = openDatabase(":memory:");
    const repo = new Repository(db);
    const directory = mkdtempSync(join(tmpdir(), "kengine-explore-"));
    const config = configFor(directory);
    prepareSupply(repo);
    repo.discoveries.saveQuestion({ question: "我的私人笔记里的阈值是多少", status: "saved" });
    const seen: SearchInput[] = [];
    const tools = {
      search: async (input: SearchInput) => {
        seen.push(input);
        return [{
          url: "https://example.test/moon-rotation",
          title: "月球同步自转",
          snippet: quote,
          source_adapter: "tavily",
          raw_content: markdown,
        } satisfies RawCandidate];
      },
      acquire: async () => ({ ok: false as const, reason: "已有正文" }),
    };
    try {
      expect(describeExplore(repo, config, now, tools).allowed).toBe(true);
      const frontiers = db.prepare("SELECT COUNT(*) FROM search_frontiers").pluck().get();
      const first = await runExplore(repo, config, now, { tools });
      expect(first.status).toBe("completed");
      expect(first.discoveries).toHaveLength(1);
      expect(first.discoveries[0]?.explanation).toContain(quote);
      expect(seen.every((input) => input.anyTime === true)).toBe(true);
      expect(seen.map((input) => input.query).join(" ")).not.toContain("私人笔记");
      expect(first.queries.every((angle) => !angle.query.includes("私人笔记"))).toBe(true);
      expect(db.prepare("SELECT COUNT(*) FROM search_frontiers").pluck().get()).toBe(frontiers);
      const today = loadToday(repo, now);
      expect(today.discovery?.id).toBe(loadToday(repo, now).discovery?.id);

      expect(repo.discoveries.getExploreCache(`search:${first.queries[0]!.id}`, now.toISOString())).toBeTruthy();
      const cachedSearch = JSON.parse(repo.discoveries.getExploreCache(`search:${first.queries[0]!.id}`, now.toISOString())!.payload_json) as RawCandidate[];
      expect(cachedSearch[0]?.url).toBe("https://example.test/moon-rotation");
      const again = await runExplore(repo, config, now, { tools });
      expect(again.status).toBe("completed");
      expect(again.queries.map((angle) => angle.id)).not.toEqual(first.queries.map((angle) => angle.id));
    } finally {
      db.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("blocks unknown prices and failed searches without hiding local study", async () => {
    const db = openDatabase(":memory:");
    const repo = new Repository(db);
    const directory = mkdtempSync(join(tmpdir(), "kengine-explore-"));
    prepareSupply(repo);
    const unknown = configFor(directory, { TAVILY_CNY_PER_1K_REQUESTS: "" });
    const tools = {
      search: async () => { throw new Error("网络不可用"); },
      acquire: async () => ({ ok: false as const, reason: "网络不可用" }),
    };
    try {
      const blocked = await runExplore(repo, unknown, now, { tools });
      expect(blocked.status).toBe("blocked");
      expect(blocked.reason).toMatch(/单价未知/);
      const failed = await runExplore(repo, configFor(directory), now, { tools, acceptUnknown: true });
      expect(failed.status).toBe("failed");
      expect(loadToday(repo, now).discovery?.id).toEqual(expect.any(String));
    } finally {
      db.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("rejects sources that have no locatable quote", async () => {
    const db = openDatabase(":memory:");
    const repo = new Repository(db);
    const directory = mkdtempSync(join(tmpdir(), "kengine-explore-"));
    prepareSupply(repo);
    try {
      const result = await runExplore(repo, configFor(directory), now, {
        tools: {
          search: async () => [{
            url: "https://example.test/short",
            title: "没有原句",
            snippet: "短",
            source_adapter: "tavily",
            raw_content: "短句。".repeat(120),
          }],
          acquire: async () => ({ ok: false, reason: "不应抓取" }),
        },
      });
      expect(result.discoveries).toEqual([]);
      expect(result.rejections[0]?.reason).toMatch(/原句|正文/);
    } finally {
      db.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
