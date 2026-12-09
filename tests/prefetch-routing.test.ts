import type { LookupAddress } from "node:dns";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseConfig } from "../src/config.js";
import {
  adaptersForQuery,
  createSearchAdapters,
  JinaCircuitBreaker,
  acquireDocument,
} from "../src/search/index.js";
import {
  enforceDomainCap,
  mergeDomainBlacklist,
  prefetchRejectReason,
  selectCandidatesForFetch,
} from "../src/pipeline/filter.js";
import { officialSourceForNode } from "../src/pipeline/official-sources.js";
import { withBochaSiteExcludes } from "../src/search/index.js";
import { Telemetry } from "../src/telemetry.js";

const { lookupMock } = vi.hoisted(() => ({ lookupMock: vi.fn<() => Promise<LookupAddress[]>>() }));
vi.mock("node:dns/promises", () => ({ lookup: lookupMock }));

describe("pre-fetch guards", () => {
  it("caps candidates per registrable domain (ignore www.)", () => {
    const items = [
      { url: "https://www.php.cn/a" },
      { url: "https://php.cn/b" },
      { url: "https://php.cn/c" },
      { url: "https://example.org/d" },
    ];
    const { accepted, rejected } = enforceDomainCap(items, (item) => item.url, 2);
    expect(accepted.map(({ url }) => url)).toEqual([
      "https://www.php.cn/a",
      "https://php.cn/b",
      "https://example.org/d",
    ]);
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason).toBe("来源配额跳过（php.cn，上限 2 篇）");
  });

  it("rejects hard-ad URL paths, titles, and default low-quality domains before fetch", () => {
    const blacklist = mergeDomainBlacklist([]);
    expect(prefetchRejectReason("https://www.php.cn/faq/1.html", "普通标题", blacklist))
      .toContain("php.cn");
    expect(prefetchRejectReason("https://school.example/peixun/ai", "AI 课程", blacklist))
      .toContain("URL 路径硬广");
    expect(prefetchRejectReason("https://ok.example/guide", "本地培训哪家好推荐", blacklist))
      .toContain("标题硬广");
    expect(prefetchRejectReason("https://ok.example/guide", "封面 CTR 对照复盘", blacklist)).toBeNull();
  });

  it("applies blacklist and domain cap before truncating to limit", () => {
    const blacklist = mergeDomainBlacklist([]);
    const pool = [
      ...Array.from({ length: 11 }, (_, index) => ({
        url: `https://www.php.cn/faq/${index}`,
        title: `SEO ${index}`,
      })),
      { url: "https://a.example/guide-1", title: "封面 CTR 对照" },
      { url: "https://a.example/guide-2", title: "标题 A/B" },
      { url: "https://a.example/guide-3", title: "第三篇同域" },
      { url: "https://b.example/case", title: "复盘案例" },
      { url: "https://c.example/howto", title: "发布合规清单" },
    ];
    const { selected, skippedBlacklist, skippedDomainCap } = selectCandidatesForFetch(
      pool,
      (item) => item,
      { limit: 5, blacklist, maxPerDomain: 2 },
    );
    expect(skippedBlacklist).toBe(11);
    expect(skippedDomainCap).toBe(1);
    expect(selected).toHaveLength(4);
    expect(selected.map(({ url }) => url)).toEqual([
      "https://a.example/guide-1",
      "https://a.example/guide-2",
      "https://b.example/case",
      "https://c.example/howto",
    ]);
  });

  it("appends -site:php.cn to Bocha queries by default", () => {
    expect(withBochaSiteExcludes("小红书 封面 A/B")).toBe("小红书 封面 A/B -site:php.cn");
    expect(withBochaSiteExcludes("小红书 -site:php.cn 复盘")).toBe("小红书 -site:php.cn 复盘");
  });
});

describe("official WeChat Mini Program introduction sources", () => {
  const topic = { name: "小程序开发", domain_type: "OPEN_TECH" } as const;
  const node = { title: "读懂微信小程序官方文档并画出项目与账号结构图", stage: "L1" } as const;
  const source = officialSourceForNode(topic, node);
  const host = "developers.weixin.qq.com";
  const doc = (path: string) => `https://${host}/miniprogram/dev/${path}`;
  const quickstart = doc("framework/quickstart/getstart.html");
  const structure = doc("framework/structure.html");
  const app = doc("reference/configuration/app.html");
  const page = doc("reference/configuration/page.html");
  const config = doc("framework/config.html");

  const select = (urls: string[], limit = 20, blacklist = new Set<string>()) => selectCandidatesForFetch(
    urls, (url) => ({ url, title: "正常标题" }), { limit, blacklist, maxPerDomain: 2, officialSource: source },
  );

  it("ranks the four relevant documents at the first official hit and keeps the original order of other sources", () => {
    const first = "https://first.example/guide";
    const second = "https://second.example/guide";
    const game = `https://${host}/minigame/dev/wxcloud/basis/quickstart.html`;
    const unrelated = doc("framework/open-ability/login.html");
    const spoof = `https://${host}.example/miniprogram/dev/framework/structure.html`;
    const pool = [first, game, spoof, config, second, unrelated, `${app}?lang=en`, page, structure, quickstart, app];
    const result = select(pool);
    expect(result.selected).toEqual([first, spoof, quickstart, structure, app, page, second]);
    expect(result.rejected.map(({ item }) => item)).toEqual([game, config, unrelated]);
    expect(result.rejected.every(({ reason }) => reason === `来源配额跳过（${host}，上限 4 篇）`)).toBe(true);
    expect(select(pool, 6).selected).toEqual([first, spoof, quickstart, structure, app, page]);
  });

  it("only opens extra slots for eligible official pages and respects blacklist and hard-ad checks", () => {
    const cloud = doc("wxcloudservice/wxcloud/basis/quickstart.html");
    const game = `https://${host}/minigame/dev/framework/quickstart/getstart.html`;
    const alternatePort = `https://${host}:444/miniprogram/dev/framework/quickstart/getstart.html`;
    const urlAd = doc("framework/quickstart/peixun/start.html");
    const result = select([cloud, game, alternatePort, urlAd, structure]);
    expect(result.selected).toEqual([cloud, structure]);
    expect(result.rejected).toContainEqual({ item: game, reason: `来源配额跳过（${host}，上限 2 篇）` });
    expect(result.rejected).toContainEqual({ item: alternatePort, reason: `来源配额跳过（${host}，上限 2 篇）` });
    expect(result.rejected).toContainEqual({ item: urlAd, reason: "URL 路径硬广特征（/peixun/）" });
    const blocked = select([quickstart, structure, app, page], 20, new Set(["weixin.qq.com"]));
    expect(blocked).toMatchObject({ selected: [], skippedBlacklist: 4, skippedDomainCap: 0 });
  });

  it("retains the configured quota and ordering for other curriculum nodes and domains", () => {
    const unrelatedSource = officialSourceForNode(topic, { ...node, title: "阅读微信小程序官方文档并接入微信支付" });
    expect(unrelatedSource).toBeUndefined();
    expect(officialSourceForNode({ ...topic, domain_type: "HIGH_NOISE_OPS" }, node)).toBeUndefined();
    const ordinary = ["a", "b", "c", "d"].map((path) => `https://ordinary.example/${path}`);
    const opts = { limit: 20, blacklist: new Set<string>(), maxPerDomain: 3 };
    const sameHost = [config, app, page, quickstart];
    const ordinaryRun = selectCandidatesForFetch([...sameHost, ...ordinary], (url) => ({ url, title: "正常标题" }), {
      ...opts, officialSource: unrelatedSource,
    });
    expect(ordinaryRun.selected).toEqual([...sameHost.slice(0, 3), ...ordinary.slice(0, 3)]);
    const officialRun = selectCandidatesForFetch([...sameHost, ...ordinary], (url) => ({ url, title: "正常标题" }), {
      ...opts, officialSource: source,
    });
    expect(officialRun.selected).toEqual([quickstart, app, page, config, ...ordinary.slice(0, 3)]);
    expect(officialRun.rejected).toEqual([{ item: ordinary[3], reason: "来源配额跳过（ordinary.example，上限 3 篇）" }]);
  });
});

describe("domain_type search adapter routing", () => {
  const config = parseConfig({
    TAVILY_API_KEY: "tvly-test",
    BOCHA_API_KEY: "bocha-test",
    GITHUB_TOKEN: "gh-test",
  });

  it("defaults HIGH_NOISE_OPS to chinese web only", () => {
    const log = vi.fn();
    const adapters = createSearchAdapters(config, new Telemetry(), log, { domainType: "HIGH_NOISE_OPS" });
    expect(adapters.map(({ name }) => name)).toEqual(["bocha"]);
    expect(log).toHaveBeenCalledWith(expect.stringContaining("HIGH_NOISE_OPS"));
    expect(adaptersForQuery(adapters, "HIGH_NOISE_OPS", "TUTORIAL").map(({ name }) => name)).toEqual(["bocha"]);
  });

  it("defaults OPEN_TECH to tavily and github, with github only on CASE_STUDY queries", () => {
    const adapters = createSearchAdapters(config, new Telemetry(), vi.fn(), { domainType: "OPEN_TECH" });
    expect(adapters.map(({ name }) => name)).toEqual(["tavily", "bocha", "github"]);
    expect(adaptersForQuery(adapters, "OPEN_TECH", "TUTORIAL").map(({ name }) => name)).toEqual(["tavily"]);
    expect(adaptersForQuery(adapters, "OPEN_TECH", "CASE_STUDY").map(({ name }) => name))
      .toEqual(["tavily", "github"]);
  });

  it("allows CLI allow-list overrides", () => {
    const adapters = createSearchAdapters(config, new Telemetry(), vi.fn(), {
      domainType: "HIGH_NOISE_OPS",
      allow: ["tavily", "bocha"],
    });
    expect(adapters.map(({ name }) => name)).toEqual(["tavily", "bocha"]);
  });
});

describe("Jina circuit breaker and failed request billing", () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    lookupMock.mockReset();
    lookupMock.mockResolvedValue([{ address: "1.1.1.1", family: 4 }]);
  });

  afterEach(() => vi.unstubAllGlobals());

  it("trips on the second parallel Reader service failure and skips every queued fallback", async () => {
    const notices: string[] = [];
    const circuit = new JinaCircuitBreaker((message) => notices.push(message));
    const telemetry = new Telemetry();
    const config = parseConfig({
      JINA_CNY_PER_1K_REQUESTS: "7",
    });
    const readerFinishes: Array<(response: Response) => void> = [];
    fetchMock.mockImplementation((url) => String(url) === "https://r.jina.ai/"
      ? new Promise((resolve) => readerFinishes.push(resolve))
      : Promise.resolve(new Response("Forbidden", { status: 403 })));

    const pending = Array.from({ length: 6 }, (_, index) => acquireDocument({
      url: `https://example.org/article/${index}`,
      title: "正文", snippet: "", source_adapter: "tavily",
    }, config, telemetry, circuit));
    await vi.waitFor(() => expect(readerFinishes).toHaveLength(2));
    expect(circuit.tripped).toBe(false);
    readerFinishes[0](new Response(null, { status: 429 }));
    await vi.waitFor(() => expect(telemetry.totals(6, 0).api_calls?.filter(({ kind }) => kind === "reader")).toHaveLength(1));
    expect(circuit.tripped).toBe(false);
    expect(readerFinishes).toHaveLength(2);
    readerFinishes[1](new Response(null, { status: 401 }));

    const results = await Promise.all(pending);
    expect(circuit.tripped).toBe(true);
    expect(notices).toEqual([expect.stringMatching(/连续失败已达 2 次/u)]);
    expect(results.filter((result) => !result.ok && result.reason.includes("Jina Reader 已熔断跳过"))).toHaveLength(4);
    expect(readerFinishes).toHaveLength(2);
    expect(telemetry.totals(6, 0).api_calls?.filter(({ kind }) => kind === "reader")).toHaveLength(2);
  });
});
