import { describe, expect, it } from "vitest";
import {
  cosineSimilarity, domainRejectReason, findSimilarEmbedding, hammingDistance, l0RejectReason, normalizeUrl,
  prefetchRejectReason, simhash64, truncatedBodyRejectReason,
} from "../src/pipeline/filter.js";

describe("URL and domain filtering", () => {
  it("normalizes equivalent article URLs and leaves query semantics in place", () => {
    const first = "https://EXAMPLE.org.:443/p?q=first&lang=zh&q=second&UTM_campaign=outside&spm=track#section";
    const second = "https://example.org/p?lang=zh&q=first&q=second";
    expect(normalizeUrl(first)).toBe(second);
    expect(normalizeUrl("https://example.org/p?q=second&q=first&lang=zh")).not.toBe(second);
    expect(normalizeUrl("https://example.org/p?ref=build&source=v2&from=api")).toBe(
      "https://example.org/p?from=api&ref=build&source=v2",
    );
    expect(normalizeUrl("https://example.org/?fbclid=id")).toBe("https://example.org/");
    expect(normalizeUrl("https://example.org")).toBe("https://example.org/");
  });

  it("preserves distinct SPA routes and content-addressed clips", () => {
    expect(normalizeUrl("https://example.org/app#/articles/1")).toBe("https://example.org/app#/articles/1");
    expect(normalizeUrl("https://example.org/app#!/articles/2")).toBe("https://example.org/app#!/articles/2");
    const clip = `clip:sha256:${"a1".repeat(32)}`;
    expect(normalizeUrl(clip)).toBe(clip);
  });

  it.each([
    "not a url",
    "file:///private/example",
    "https://example-user:secret@example.org/p",
    "https://example.org/note?access_token=secret",
    "https://example.org/app#/callback?token=secret",
  ])("retains a stable audit identifier for an invalid or credential-bearing input (%s)", (input) => {
    const canonical = normalizeUrl(input);
    expect(canonical).toMatch(/^urn:kengine:invalid:[\da-f]{64}$/u);
    expect(normalizeUrl(canonical)).toBe(canonical);
    expect(canonical).not.toContain("secret");
    expect(canonical).not.toBe(normalizeUrl(`${input}/other`));
  });

  it("matches the listed domain and subdomains at DNS label boundaries", () => {
    const blacklist = new Set([" Spam-SEO.COM. ", "例子.中国"]);
    expect(domainRejectReason("https://spam-seo.com/p", blacklist)).toContain("spam-seo.com");
    expect(domainRejectReason("https://books.spam-seo.com/p", blacklist)).toContain("spam-seo.com");
    expect(domainRejectReason("https://外链.例子.中国/p", blacklist)).toContain("xn--");
    expect(domainRejectReason("https://not-spam-seo.com/p", blacklist)).toBeNull();
    expect(domainRejectReason("https://spam-seo.com.example/p", blacklist)).toBeNull();
    expect(domainRejectReason("invalid", blacklist)).toBeNull();
  });
});

const technicalParagraphs = [
  "本次回放固定查询集与索引快照，分别记录召回率和平均精度。将命中结果按相关性等级转成数值，然后按场景聚合指标。",
  "基线只使用关键词，第一组先查向量再查关键词。对照组交换顺序，统一每路候选数量，并重复执行三个批次观察抖动。",
  "离线样本由历史问题抽样，覆盖冷门实体及大小写差异，线上只选择备用流量。对于重试请求，按请求编号去重。",
  "当首条召回结果与预期不符时，人工标注是否由分词错误造成。所有修改保留前后版本，用同一批标注重新验证。",
  "评测结果显示，混合排序减少空召回，但是长查询的平均耗时增加。通过缓存分词结果与并发请求降低延迟。",
  "为了控制漂移，持续跟踪最近一周线上错误日志，将旧数据与最近样本分层，检查阈值是否受少量高频问题影响。",
  "后续只保留稳定改善的配置，把单个案例的收益和整体指标分别展示。人工复核选择双方召回结果差异最大的查询。",
  "与单路检索相比，遇到精确术语时关键词权重仍有作用。调整参数前应核对基线，特别关注索引延迟和更新后的覆盖。",
  "在相同硬件和输入规模下复测吞吐率，比较索引合并过程带来的峰值内存。连续运行一晚验证并发退化是否可重现。",
  "记录不同随机种子下的标准差，保留未登录流量和长尾请求的统计。评审配置前整理输入条件与复现实验步骤。",
];
const substantive = technicalParagraphs.join("\n\n");

describe("L0 heuristics", () => {
  const sample = { url: "https://example.org/study", title: "检索回放复盘", markdown: substantive, blacklist: new Set<string>() };

  it("rejects short substantive bodies, including bodies padded with URLs", () => {
    expect(l0RejectReason({ ...sample, markdown: "很短。\n" + "https://example.org/padded-title ".repeat(60) }))
      .toMatch(/少于 300 字/u);
    expect(l0RejectReason({ ...sample, markdown: "测".repeat(299) })).toMatch(/299 字/u);
    expect(l0RejectReason({ ...sample, markdown: "测".repeat(300) })).toBeNull();
    expect(l0RejectReason({ ...sample, markdown: "测".repeat(200), sourceAdapter: "manual" })).toBeNull();
    expect(l0RejectReason({ ...sample, markdown: "测".repeat(199), sourceAdapter: "manual" })).toMatch(/少于 200 字/u);
    expect(l0RejectReason({ ...sample, markdown: substantive, blacklist: new Set(["example.org"]) }))
      .toContain("黑名单");
  });

  it("rejects truncated or paywalled bodies before L3", () => {
    const truncated = `${"分析步骤与指标口径说明".repeat(40)}\n登录后查看全文\n${"……".repeat(6)}`;
    expect(truncatedBodyRejectReason(truncated)).toMatch(/付费墙|截断|省略/u);
    expect(prefetchRejectReason("https://x.com/zhaosheng/2024", "春季招生简章", new Set())).toMatch(/硬广/u);
  });

  it("rejects repeated sales calls alongside promotional keywords", () => {
    const promotion = "零基础训练营现在报名，名额有限，扫码领取资料。回复 666 进群福利，加微信领取模板。".repeat(15);
    expect(l0RejectReason({ ...sample, markdown: `${substantive}\n\n${promotion}` })).toContain("硬广引导密度");
  });

  it("keeps technical examples and ordinary narrative references to marketing vocabulary", () => {
    const markdown = [
      substantive,
      "为检测扫码领取资料这种引流描述，评估文本分类误报。下面是样例。",
      "比如「加微信领取模板」和「回复 666」这两个样本会触发过滤。",
      "训练营与零基础教程不应改变召回率的统计方式。",
      "```jsonc",
      '{"payload": "报名训练营，限时免费，加微信领取模板，扫码领取资料，回复666"}'.repeat(16),
      "```",
      "记录扫码领取资料的页面数量，供统计分析使用。",
    ].join("\n\n");
    expect(l0RejectReason({ ...sample, markdown })).toBeNull();
  });
});

describe("L1 SimHash", () => {
  it("recognizes a near-exact Chinese repost with a replacement line and markup variations", () => {
    const original = `## 回放笔记\n\n${substantive}\n\n收集意见后更新示例场景。`;
    const edited = `## 回放笔记\n\n${technicalParagraphs[0]}\n\n${technicalParagraphs.slice(1).join("\n")}\n\n其他说明请见本周记录。`;
    const hash = simhash64(original);
    expect(hash).toMatch(/^[\da-f]{16}$/u);
    expect(simhash64(original.replace(/\n/gu, "\r\n"))).toBe(hash);
    expect(hammingDistance(hash, simhash64(edited))).toBeLessThanOrEqual(3);
  });

  it("keeps unrelated articles and distinguishes CJK text with no spaces", () => {
    const unrelated = "热锅后倒入橄榄油爆香蒜末，番茄压碎成汁，加入香草慢炖。将长粒米提前洗净浸泡，沥干后拌入浓汤煮至收干。";
    expect(hammingDistance(simhash64(substantive), simhash64(unrelated.repeat(12)))).toBeGreaterThan(3);
    expect(hammingDistance(simhash64(substantive), simhash64("猫狗鸟鱼松鼠熊猫蜘蛛蚂蚁海豚章鱼企鹅鲸鱼".repeat(13))))
      .toBeGreaterThan(3);
    expect(hammingDistance("0000000000000000", "0000000000000007")).toBe(3);
    expect(hammingDistance("0000000000000000", "ffffffffffffffff")).toBe(64);
    expect(hammingDistance("invalid", "0000000000000000")).toBe(64);
  });
});

describe("L2 embedding similarities", () => {
  it("returns zero for incompatible or invalid vectors without losing meaningful scaling", () => {
    expect(cosineSimilarity([], [])).toBe(0);
    expect(cosineSimilarity([0, 0], [1, 0])).toBe(0);
    expect(cosineSimilarity([1], [1, 0])).toBe(0);
    expect(cosineSimilarity([Infinity], [1])).toBe(0);
    expect(cosineSimilarity([NaN], [1])).toBe(0);
    expect(cosineSimilarity([1e250, -1e250], [-1e-250, 1e-250])).toBe(-1);
  });

  it("uses the inclusive 0.86 cutoff and finds the highest prior match", () => {
    const atBoundary = [0.86, Math.sqrt(1 - 0.86 ** 2)];
    const belowBoundary = [0.859, Math.sqrt(1 - 0.859 ** 2)];
    expect(findSimilarEmbedding([1, 0], [belowBoundary], (value) => value)).toBeUndefined();
    expect(findSimilarEmbedding([1, 0], [atBoundary], (value) => value)?.similarity).toBeCloseTo(0.86);
    const existing = [
      { id: "missing", vector: null },
      { id: "lower", vector: atBoundary },
      { id: "best", vector: [1, 0.09] },
      { id: "same-best-second", vector: [1, 0.09] },
    ];
    expect(findSimilarEmbedding([1, 0], existing, ({ vector }) => vector)?.item.id).toBe("best");
  });
});
