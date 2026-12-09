import { describe, expect, it, vi } from "vitest";
import type { z } from "zod";
import { parseConfig } from "../src/config.js";
import { openDatabase, Repository } from "../src/db/index.js";
import type { ModelGateway } from "../src/models/index.js";
import { collectDocument } from "../src/pipeline/collection.js";
import { discoverCandidates } from "../src/pipeline/discovery.js";
import { executeRun, runDiscovery } from "../src/pipeline/engine.js";
import { mergeDomainBlacklist } from "../src/pipeline/filter.js";
import { classifyXiaohongshuOfficialPage } from "../src/pipeline/official-sources.js";
import { createSearchAdapters, type SearchAdapter } from "../src/search/index.js";
import { Telemetry } from "../src/telemetry.js";

const queries = [
  { intent_type: "TUTORIAL", query_text: "agent tracing dataset implementation" },
  { intent_type: "BLOG", query_text: "structured tool failures tradeoffs" },
  { intent_type: "CASE_STUDY", query_text: "latency retry benchmark" },
  { intent_type: "CASE_STUDY", query_text: "eval coverage for agent handoffs benchmark" },
];

const models: ModelGateway = {
  async completeJson<T>(request: { schema?: z.ZodType<T> }) {
    return request.schema!.parse({ queries });
  },
  async embed() { return [1]; },
  embeddingIdentity() { return "test"; },
};

describe("discovery and collection", () => {
  it("keeps other providers running and stores the selected document and bad URL", async () => {
    const db = openDatabase(":memory:");
    try {
      const repo = new Repository(db);
      const topic = repo.createTopicWithNodes({ name: "AI Agent 开发", domain_type: "OPEN_TECH" }, [{
        code: "L3-01", stage: "L3", title: "错误归因", deliverable: "提交对照报告",
      }]);
      const node = repo.listNodes(topic.id)[0];
      const run = repo.startRun({ topic_id: topic.id, node_id: node.id });
      const telemetry = new Telemetry();
      const config = parseConfig({});
      const text = "执行评测前固定数据集，并单独报告工具失败计数和重复调用的比例。".repeat(25);
      const adapters: SearchAdapter[] = [{
        name: "unavailable",
        async search() { throw new Error("HTTP 403"); },
      }, {
        name: "working",
        async search({ intent }) {
          return [{ url: `https://example.com/${intent}`, title: "归因与评测", source_adapter: "working", snippet: "", raw_content: text }];
        },
      }];
      const logged: string[] = [];
      // Prefer the working adapter as the single primary web source per query.
      const orderedAdapters = [adapters[1], adapters[0]];
      const hits = await discoverCandidates({
        topic, node, run, repo, adapters: orderedAdapters, models, telemetry, log: (message) => logged.push(message),
        blacklist: new Set(), maxResultsPerDomain: 20,
      }, { limit: 3, incremental: false });
      expect(hits).toHaveLength(3);
      expect(logged).toHaveLength(0);
      // One primary web adapter × 4 queries (no github in this fixture list).
      expect(repo.listSearchFrontiers(node.id)).toHaveLength(4);
      expect(repo.listSearchFrontiers(node.id).filter(({ failure_reason }) => failure_reason)).toHaveLength(0);
      await expect(discoverCandidates({
        topic, node, run, repo, adapters: adapters.slice(0, 1), models, telemetry, log: () => undefined,
        blacklist: new Set(), maxResultsPerDomain: 20,
      }, { limit: 3, incremental: false })).rejects.toThrow("所有搜索调用失败");

      const context = { repo, telemetry, config, nodeId: node.id, runId: run.id };
      const first = await collectDocument(hits[0].candidate, context);
      expect(first.raw_markdown).toBe(text);
      expect(first.funnel_status).toBeNull();
      const failure = await collectDocument({
        url: "http://127.0.0.1/secret", title: "不公开的链接", source_adapter: "manual", snippet: "",
      }, context);
      expect(failure.funnel_status).toBe("FETCH_FAILED");
      expect(failure.reject_reason).toMatch(/非公开/);
      expect(repo.listRawAttempts(run.id)).toHaveLength(2);
    } finally {
      db.close();
    }
  });

  it("runs six planned searches with at most two provider requests in flight and no retry", async () => {
    const db = openDatabase(":memory:");
    try {
      const repo = new Repository(db);
      const topic = repo.createTopicWithNodes({ name: "账号复盘", domain_type: "HIGH_NOISE_OPS" }, [{
        code: "L1-01", stage: "L1", title: "定义运营指标", deliverable: "提交指标对照表",
      }]);
      const [node] = repo.listNodes(topic.id);
      const run = repo.startRun({ topic_id: topic.id, node_id: node.id });
      const sixQueries = [...queries,
        { intent_type: "TUTORIAL", query_text: "creator dashboard metrics 操作步骤" },
        { intent_type: "BLOG", query_text: "search traffic attribution 数据对照" },
      ];
      const runModels: ModelGateway = {
        ...models,
        async completeJson(request) { return request.schema!.parse({ queries: sixQueries }); },
      };
      let active = 0;
      let peak = 0;
      const search = vi.fn<SearchAdapter["search"]>(async ({ query }) => {
        active++;
        peak = Math.max(peak, active);
        await Promise.resolve();
        active--;
        if (query.startsWith(queries[0].query_text)) throw new Error("HTTP 429");
        return [];
      });
      const telemetry = new Telemetry();
      const hits = await discoverCandidates({
        topic, node, run, repo, adapters: [{ name: "bocha", search }], models: runModels,
        telemetry, log: () => undefined, blacklist: new Set(), maxResultsPerDomain: 2,
      }, { limit: 8, incremental: false });
      expect(hits).toHaveLength(0);
      expect(search).toHaveBeenCalledTimes(6);
      expect(peak).toBe(2);
      expect(repo.listSearchFrontiers(node.id).filter(({ failure_reason }) => failure_reason)).toEqual([
        expect.objectContaining({ failure_reason: "bocha · HTTP 429" }),
      ]);
      expect(telemetry.totals(0, 0).notices).toContain("搜索请求失败 1/6 次 · bocha · HTTP 429");
    } finally {
      db.close();
    }
  });

  it("queries Xiaohongshu official articles first and audits non-document URLs before using fetch slots", async () => {
    const db = openDatabase(":memory:");
    try {
      const repo = new Repository(db);
      const topic = repo.createTopicWithNodes({ name: "小红书起号与推广", domain_type: "HIGH_NOISE_OPS" }, [{
        code: "L1-01", stage: "L1", title: "拆解流量分发与冷启动", deliverable: "画出流量入口并记录指标口径",
      }]);
      const [node] = repo.listNodes(topic.id);
      const run = repo.startRun({ topic_id: topic.id, node_id: node.id });
      repo.addSearchFrontier({
        node_id: node.id, query_text: "之前的检索", query_hash: "fixture", intent_type: "TUTORIAL",
        adapter_name: "bocha", results_fetched: 9, results_passed: 0,
      });
      const plan = [
        { intent_type: "TUTORIAL", query_text: "笔记曝光量 数据导出步骤" },
        { intent_type: "TUTORIAL", query_text: "自然搜索曝光记录 方法" },
        { intent_type: "TUTORIAL", query_text: "互动率 计算 验证操作" },
        { intent_type: "TUTORIAL", query_text: "从后台定位异常点击 操作" },
        { intent_type: "BLOG", query_text: "推荐入口对比 流量来源数据" },
        { intent_type: "CASE_STUDY", query_text: "CTR 测试 数据对照" },
      ];
      const runModels: ModelGateway = {
        ...models,
        async completeJson(request) { return request.schema!.parse({ queries: plan }); },
      };
      const hit = (url: string, title: string, sourceAdapter = "bocha") => ({ url, title, source_adapter: sourceAdapter, snippet: "" });
      const creatorLanding = hit("https://creator.xiaohongshu.com/mcn-introduce", "MCN 机构介绍");
      const unrelatedMarkdown = hit("https://school.xiaohongshu.com/open/package/batch-pack.md", "批量打包");
      const schoolLanding = hit("https://school.xiaohongshu.com/", "电商学习中心", "tavily");
      const spoof = hit("https://school.xiaohongshu.com.example.org/spoof", "冒充官方");
      const rule = hit("https://school.xiaohongshu.com/rule/detail/10133", "内容质量欠佳实施细则");
      const disclosure = hit("https://fe.xiaohongshu.com/ditto/vincent/b9ca419956094c3aafaa7c2354aff1c8", "热议话题规则", "tavily");
      const recap = hit("https://example.org/recap", "搜索流量对照复盘", "tavily");
      let officialFinished = false;
      const bocha = vi.fn<SearchAdapter["search"]>(async (input) => {
        if (!input.includeDomains?.length) {
          expect(officialFinished).toBe(true);
          return input.query.startsWith(`小红书 ${plan[0].query_text} `) ? [unrelatedMarkdown] : [];
        }
        await Promise.resolve();
        officialFinished = true;
        return [creatorLanding, spoof, rule];
      });
      const tavily = vi.fn<SearchAdapter["search"]>(async ({ intent }) => {
        expect(officialFinished).toBe(true);
        return intent === "CASE_STUDY" ? [schoolLanding, recap] : [disclosure];
      });
      const telemetry = new Telemetry();
      const hits = await discoverCandidates({
        topic, node, run, repo, adapters: [{ name: "tavily", search: tavily }, { name: "bocha", search: bocha }],
        models: runModels, telemetry, log: () => undefined, blacklist: new Set(["php.cn"]), maxResultsPerDomain: 2,
      }, { limit: 3, incremental: false });
      expect(bocha).toHaveBeenCalledTimes(4);
      expect(tavily).toHaveBeenCalledTimes(2);
      expect(bocha.mock.calls[0][0]).toMatchObject({
        includeDomains: ["creator.xiaohongshu.com", "school.xiaohongshu.com", "fe.xiaohongshu.com"],
        anyTime: true, excludeDomains: ["php.cn"],
      });
      expect(tavily.mock.calls.map(([input]) => input.intent)).toEqual(["BLOG", "CASE_STUDY"]);
      expect(tavily.mock.calls.every(([input]) => input.query.startsWith("小红书 ") && input.includeDomains === undefined)).toBe(true);
      expect(hits.map(({ candidate }) => candidate.url)).toEqual([rule.url, disclosure.url, recap.url]);
      expect(repo.listSearchFrontiers(node.id).filter(({ run_id }) => run_id === run.id)).toHaveLength(6);
      expect(telemetry.totals(3, 0).notices).toEqual(expect.arrayContaining([
        "官方检索返回 1 条非指定官方站点的候选，已跳过。",
        "抓取前已跳过 3 条小红书官方站点入口或非正文链接。",
      ]));
      const attempts = repo.listRawAttempts(run.id);
      expect(attempts).toHaveLength(4);
      expect(attempts).toEqual(expect.arrayContaining([
        expect.objectContaining({ canonical_url: spoof.url, reject_reason: "未命中本轮指定的小红书官方站点" }),
        ...[creatorLanding, unrelatedMarkdown, schoolLanding].map(({ url }) => expect.objectContaining({
          canonical_url: url, reject_reason: "小红书官方站点入口或非正文路径",
          funnel_status: "REJECT_L0_SPAM", raw_markdown: null,
        })),
      ]));
    } finally {
      db.close();
    }
  });

  it.each([
    ["https://school.xiaohongshu.com/helper/detail/1987", "document"],
    ["https://school.xiaohongshu.com/rule/detail/157/119982?source=rules_list", "document"],
    ["https://school.xiaohongshu.com/lesson/normal/ba4395753d134b2c95b2c9b0db0f715f", "document"],
    ["https://school.xiaohongshu.com/helper/home?jumpFrom=school", "non_document"],
    ["https://creator.xiaohongshu.com/publish/publish?target=article", "non_document"],
    ["https://creator.xiaohongshu.com/login", "non_document"],
    ["https://fe.xiaohongshu.com/ditto/vincent/", "non_document"],
  ])("classifies %s as %s for Xiaohongshu official discovery", (url, result) => {
    expect(classifyXiaohongshuOfficialPage(url)).toBe(result);
  });

  it("uses late clean hits to fill the limit while auditing prefetch rejects separately", async () => {
    const db = openDatabase(":memory:");
    try {
      const repo = new Repository(db);
      const topic = repo.createTopicWithNodes({ name: "账号复盘", domain_type: "HIGH_NOISE_OPS" }, [{
        code: "L3-01", stage: "L3", title: "错误归因", deliverable: "提交对照报告",
      }]);
      const [node] = repo.listNodes(topic.id);
      const run = repo.startRun({ topic_id: topic.id, node_id: node.id });
      const hit = (url: string, title = "评测复盘", raw_content?: string) => ({
        url, title, raw_content, source_adapter: "bocha", snippet: "",
      });
      const body = "固定失败任务并在重跑后核对结果。".repeat(25);
      const search = vi.fn<SearchAdapter["search"]>(async ({ intent, query }) => {
        if (intent === "TUTORIAL") return [
          ...Array.from({ length: 27 }, (_, index) => hit(`https://www.php.cn/seo/${index}`)),
          hit("https://www.good.example/Guide?utm_source=rss"),
          hit("https://www.good.example/guide"),
          hit("https://good.example/above-domain-quota"),
          hit("https://more.example/above-ordinary-limit"),
        ];
        if (intent === "BLOG") return [
          hit("https://www.good.example/Guide", "本地培训哪家好"),
          hit("https://school.example/baoming/camp"),
          hit("https://other.example/benchmark"),
        ];
        if (query.startsWith("latency")) return [
          ...Array.from({ length: 26 }, (_, index) => hit(`https://www.php.cn/seo/${index}`)),
          hit("https://www.good.example/Guide", "对照评测复盘", body),
        ];
        return [];
      });
      const telemetry = new Telemetry();
      const hits = await discoverCandidates({
        topic, node, run, repo, adapters: [{ name: "bocha", search }], models, telemetry,
        log: () => undefined, blacklist: mergeDomainBlacklist([]), maxResultsPerDomain: 2,
      }, { limit: 3, incremental: false });
      expect(search).toHaveBeenCalledTimes(4);
      expect(hits.map(({ candidate }) => candidate.url)).toEqual([
        "https://other.example/benchmark", "https://www.good.example/Guide", "https://www.good.example/guide",
      ]);
      expect(hits[1].candidate.raw_content).toBe(body);
      const rejected = repo.listRawAttempts(run.id);
      expect(rejected).toHaveLength(29);
      expect(rejected.every((attempt) => attempt.funnel_status === "REJECT_L0_SPAM" && attempt.raw_markdown === null)).toBe(true);
      expect(rejected.find(({ canonical_url }) => canonical_url.includes("school.example"))?.reject_reason).toContain("URL 路径硬广");
      expect(rejected.find(({ canonical_url }) => canonical_url.includes("above-domain-quota"))?.reject_reason).toBe("来源配额跳过（good.example，上限 2 篇）");
      expect(rejected.some(({ canonical_url }) => canonical_url.includes("above-ordinary-limit"))).toBe(false);
      expect(telemetry.totals(3, 0).notices).toEqual([
        expect.stringContaining("黑名单/硬广 28 条，来源配额跳过 1 条；保留 3/3 个抓取名额"),
      ]);
    } finally {
      db.close();
    }
  });

  it("acquires all four eligible official pages in discovery and keeps direct sources at the ordinary cap", async () => {
    const db = openDatabase(":memory:");
    try {
      const repo = new Repository(db);
      const topic = repo.createTopicWithNodes({ name: "小程序开发", domain_type: "OPEN_TECH" }, [{
        code: "L1-01", stage: "L1", title: "读懂微信小程序官方文档并画出项目与账号结构图", deliverable: "结构图",
      }]);
      const [node] = repo.listNodes(topic.id);
      const host = "developers.weixin.qq.com";
      const url = (path: string) => `https://${host}/miniprogram/dev/${path}`;
      const expected = ["framework/quickstart/getstart.html", "framework/structure.html", "reference/configuration/app.html", "reference/configuration/page.html"];
      const overview = "framework/config.html";
      const candidates = [overview, ...[...expected].reverse()].map((path) => ({
        url: url(path), title: "小程序入门", source_adapter: "tavily", snippet: "", raw_content: "小程序项目应记录每个页面的入口文件与全局配置。".repeat(30),
      }));
      const runModels: ModelGateway = {
        ...models,
        async completeJson(request) {
          if (request.role !== "judge") return models.completeJson(request);
          return request.schema!.parse({
            item_type: "TUTORIAL", scores: { specificity: 8, novelty: 1, timeliness: 8, anti_ad: 9 },
            knowledge_delta: "本轮没有新增观点", limitation: null, reject_reason: "测试无需抽取",
          });
        },
      };
      const context = {
        repo, models: runModels, config: parseConfig({}), telemetry: new Telemetry(),
        log: () => undefined, blacklist: new Set<string>(), skipEmbedding: true,
      };
      const adapters: SearchAdapter[] = [{ name: "tavily", async search() { return candidates; } }];
      const run = await runDiscovery({ topic, node }, context, adapters, { limit: 4, incremental: false });
      const attempts = repo.listRawAttempts(run.id);
      expect(run.total_fetched).toBe(4);
      expect(attempts.filter(({ raw_markdown }) => raw_markdown).map(({ canonical_url }) => canonical_url)).toEqual(expected.map(url));
      expect(attempts.find(({ canonical_url }) => canonical_url === url(overview))).toMatchObject({
        raw_markdown: null, reject_reason: `来源配额跳过（${host}，上限 4 篇）`,
      });

      const direct = await executeRun({ topic, node }, { ...context, telemetry: new Telemetry() }, async () => candidates.map((candidate) => ({
        candidate: { ...candidate, source_adapter: "manual", url: `${candidate.url}?manual=true` },
      })));
      const directAttempts = repo.listRawAttempts(direct.id);
      expect(directAttempts.filter(({ raw_markdown }) => raw_markdown)).toHaveLength(2);
      expect(directAttempts.filter(({ reject_reason }) => reject_reason === `来源配额跳过（${host}，上限 2 篇）`)).toHaveLength(3);
    } finally {
      db.close();
    }
  });

  it("adds built-in low quality site exclusions to the HIGH_NOISE_OPS Bocha request", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({ code: 200, data: null }));
    vi.stubGlobal("fetch", fetch);
    try {
      const [bocha] = createSearchAdapters(parseConfig({ BOCHA_API_KEY: "fixture" }), new Telemetry(), () => undefined, {
        domainType: "HIGH_NOISE_OPS",
      });
      await bocha.search({ query: "小红书 账号复盘 -SITE:PHP.CN", limit: 5 });
      expect(fetch.mock.calls[0][0]).toBe("https://api.bocha.cn/v1/web-search");
      expect(JSON.parse(String(fetch.mock.calls[0][1]?.body)).query).toBe("小红书 账号复盘 -SITE:PHP.CN -site:tusij.com");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
