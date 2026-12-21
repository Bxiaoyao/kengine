import type { LookupAddress } from "node:dns";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseConfig } from "../src/config.js";
import {
  adaptersForQuery,
  createSearchAdapters,
  JinaCircuitBreaker,
  acquireDocument,
} from "../src/search/index.js";
import { alignmentFocus, deliverableMismatchReason } from "../src/pipeline/alignment.js";
import {
  enforceDomainCap,
  mergeDomainBlacklist,
  prefetchRejectReason,
  selectCandidatesForFetch,
} from "../src/pipeline/filter.js";
import { githubSearchQuery } from "../src/search/adapters.js";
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

describe("deliverable alignment", () => {
  const xhsNode = {
    title: "用固定对照实验测试封面与标题变体",
    deliverable: "一份A/B对照表：同一选题下至少2篇笔记（或同一篇的2版封面/标题），列出曝光、封面点击率、互动数据，得出哪种变体更优及依据。",
    search_hints: ["小红书 封面 点击率 测试", "小红书 标题 关键词 排版", "小红书 笔记 选题 对比 数据"],
  };
  const agentNode = {
    title: "做单变量对照实验并产出基准对照表",
    deliverable: "提交对照表：固定同一评测集，只改变一个变量（模型、提示词、工具描述、步数上限之一），每组至少 3 次运行，列出指标的均值/波动、失败类别变化与结论，并附可复现脚本。",
    search_hints: ["single variable ablation agent evaluation", "agent A/B test fixed benchmark reproducibility", "LLM agent 对照实验 消融", "run agent evaluation multiple times variance"],
  };

  it("keeps on-node titles and drops other platforms or unrelated headlines before fetch", () => {
    const xhs = alignmentFocus({ name: "小红书起号与推广", domain_type: "HIGH_NOISE_OPS" }, xhsNode);
    expect(deliverableMismatchReason("小红书封面点击率对照复盘", "https://example.org/xhs", xhs)).toBeNull();
    expect(deliverableMismatchReason("主图点击率从0.5%到3%!亚马逊卖家必学", "https://example.org/amazon", xhs))
      .toContain("其他平台");
    expect(deliverableMismatchReason("小红书数据复盘总结技巧", "https://example.org/recap", xhs, "只讲后台指标口径和日常记录"))
      .toContain("交付物关键词");
    expect(deliverableMismatchReason("内容质量欠佳实施细则", "https://school.xiaohongshu.com/rule/detail/10133", xhs))
      .toBeNull();

    const agent = alignmentFocus({ name: "AI Agent 开发", domain_type: "OPEN_TECH" }, agentNode);
    expect(deliverableMismatchReason("LLM agent evaluation reproducibility case study", "https://example.org/eval", agent))
      .toBeNull();
    expect(deliverableMismatchReason("Medium", "https://medium.com/p/1", agent)).toContain("交付物关键词");
  });

  it("lets aligned titles fill the fetch limit after off-node results are removed", () => {
    const focus = alignmentFocus({ name: "小红书起号与推广", domain_type: "HIGH_NOISE_OPS" }, xhsNode);
    const pool = [
      { url: "https://spam.example/amazon", title: "亚马逊主图点击率优化" },
      { url: "https://ok.example/cover", title: "小红书封面点击率 A/B 对照" },
      { url: "https://ok.example/title", title: "小红书标题关键词排版实验" },
    ];
    const { selected, skippedAlignment } = selectCandidatesForFetch(pool, (item) => item, {
      limit: 2, blacklist: new Set(), maxPerDomain: 2, alignment: focus,
    });
    expect(skippedAlignment).toBe(1);
    expect(selected.map(({ url }) => url)).toEqual([
      "https://ok.example/cover",
      "https://ok.example/title",
    ]);
  });

  it("strips Chinese web exclusions from GitHub repository queries", () => {
    expect(githubSearchQuery("LLM agent evaluation -培训 -训练营 -零基础 -加微"))
      .toBe("LLM agent evaluation");
    expect(githubSearchQuery(
      "open source agent benchmark case study failure classification Wilson interval results -培训 -训练营",
    )).toBe("agent benchmark failure");
    expect(githubSearchQuery(
      "agent 评估基准 开源 reference implementation agent evaluation reproducibility benchmark -培训",
    )).toBe("agent benchmark evaluation");
  });
});
