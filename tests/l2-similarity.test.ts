import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { parseConfig } from "../src/config.js";
import { openDatabase, Repository } from "../src/db/index.js";
import type { ModelGateway } from "../src/models/index.js";
import { embedLocally, localEmbeddingIdentity } from "../src/models/local-embedding.js";
import { executeRun } from "../src/pipeline/engine.js";
import { cosineSimilarity } from "../src/pipeline/filter.js";
import { findSimilarDocument, fingerprintL2 } from "../src/pipeline/l2-similarity.js";
import type { RawCandidate } from "../src/schemas/index.js";
import { Telemetry } from "../src/telemetry.js";

function readFixture(name: string): string {
  return readFileSync(new URL(`../fixtures/${name}`, import.meta.url), "utf8");
}

const original = readFixture("sample_clip.md");
const rewrites = ["sample_clip_rewrite.md", "sample_clip_rewrite_v3.md", "sample_clip_rewrite_v5.md"];

function compare(before: string, after: string, cosine?: number) {
  const candidate = { identity: localEmbeddingIdentity, vector: cosine === undefined ? embedLocally(after) : [1, 0] };
  const history = {
    identity: localEmbeddingIdentity,
    vector: cosine === undefined ? embedLocally(before) : [cosine, Math.sqrt(1 - cosine ** 2)],
  };
  return {
    cosine: cosineSimilarity(candidate.vector, history.vector),
    match: findSimilarDocument(candidate, [history], (entry) => entry, () => fingerprintL2(after), () => fingerprintL2(before)),
  };
}

describe("L2 hybrid similarity", () => {
  it.each(rewrites)("folds %s below the ordinary cosine threshold", (name) => {
    const { cosine, match } = compare(original, readFixture(name));
    expect(cosine).toBeLessThan(0.86);
    expect(match).toMatchObject({ kind: "hybrid", reason: expect.stringContaining("量化指纹匹配") });
  });

  it("keeps unrelated material with matching percentages and a localized single-value coincidence", () => {
    const unrelated = "# 材料老化测定\n" +
      "陶瓷试片在高温真空箱中经过热循环，质量偏差 3.1% 到 6.8%。电极孔隙率 18% 到 27%，样本吸水率从 2.4% 到 4.1%。";
    const single = "# 小红书封面 CTR 实操复盘\n" +
      "背景：账号粉丝不多，工具类内容。本复盘只改封面和选题，方便归因。标题放入具体结果，封面主图只保留视觉焦点。" +
      "文案对应封面承诺，避免标题党跳失；对照实拍。改版后日均 CTR：6.8%。";

    expect(compare(original, unrelated, 0.5).match).toBeUndefined();
    expect(compare(original, single, 0.8).match).toBeUndefined();
  });

  it("checks vector identity and dimension before using text, and preserves direct cosine behavior", () => {
    const text = vi.fn(() => fingerprintL2(original));
    const query = { identity: "one", vector: [1, 0] };
    const wrongIdentity = { identity: "two", vector: [1, 0] };
    const wrongDimension = { identity: "one", vector: [1] };
    expect(findSimilarDocument(query, [wrongIdentity, wrongDimension], (entry) => entry, text, text)).toBeUndefined();
    expect(findSimilarDocument(query, [query], (entry) => entry, text, text)).toMatchObject({ kind: "cosine", cosine: 1 });
    expect(text).not.toHaveBeenCalled();
  });
});

function clip(url: string, title: string, markdown: string): RawCandidate {
  return { url, title, snippet: "", raw_content: markdown, source_adapter: "manual" };
}

const source = clip("https://example.com/original", "封面 CTR 优化", original);
const reworked = clip("https://example.com/reworked", "单变量实验手记", readFixture("sample_clip_rewrite_v5.md"));

function modelFixture(calls: string[]): ModelGateway {
  const thesis = "固定选题有利于分析封面改版效果。";
  const scores = { specificity: 9, novelty: 8, timeliness: 9, anti_ad: 9 };
  return {
    embeddingIdentity: () => localEmbeddingIdentity,
    async embed(text) { return embedLocally(text); },
    async completeJson(request) {
      calls.push(request.role);
      if (request.role === "judge") {
        return request.schema!.parse({ item_type: "BLOG", scores, knowledge_delta: thesis, limitation: null, reject_reason: null });
      }
      const { source: { markdown } } = request.input as { source: { markdown: string } };
      const quote = markdown.split("\n").find((line) => line.startsWith("# ")) ?? markdown;
      const output = {
        item_type: "BLOG", title: "试验复盘", one_line_summary: thesis, candidate_claims: [thesis],
        knowledge_delta: thesis, evidence_quotes: [quote], scores: { ...scores, total: 8.65 },
        payload: { core_thesis: thesis, key_tradeoffs: [], counter_intuitive_points: [], applicable_scenarios: [], limitations_or_bias: "单一主题" },
      };
      return request.parse!(output);
    },
  };
}

describe("L2 hybrid pipeline integration", () => {
  it.each(["persisted history", "same-run pending wave", "concurrent commit"])("folds a low-cosine rewrite in %s with auditable evidence", async (scope) => {
    const db = openDatabase(":memory:");
    try {
      const repo = new Repository(db);
      const topic = repo.createTopicWithNodes({ name: "封面优化", domain_type: "HIGH_NOISE_OPS" }, [
        { code: "L3-01", stage: "L3", title: "控制变量", deliverable: "对照封面效果" },
      ]);
      const [node] = repo.listNodes(topic.id);
      const calls: string[] = [];
      const models = modelFixture(calls);
      const context = { repo, config: parseConfig({}), blacklist: new Set<string>(), log: vi.fn() };
      const run = (candidates: RawCandidate[], gateway = models) => executeRun({ topic, node }, { ...context, models: gateway, telemetry: new Telemetry() }, async () =>
        candidates.map((candidate) => ({ candidate })));

      if (scope === "persisted history") expect((await run([source])).total_passed).toBe(1);
      const gateway: ModelGateway = scope === "concurrent commit" ? {
        ...models,
        async completeJson(request) {
          if (request.role === "extractor") expect((await run([source])).total_passed).toBe(1);
          return models.completeJson(request);
        },
      } : models;
      const completed = await run(scope === "same-run pending wave" ? [source, reworked] : [reworked], gateway);

      expect(completed.total_passed).toBe(scope === "same-run pending wave" ? 1 : 0);
      const [item] = repo.listKnowledgeItems({ topic_id: topic.id });
      expect(item.related_urls).toEqual([reworked.url]);
      expect(repo.listRawAttempts(completed.id).find(({ canonical_url }) => canonical_url === reworked.url)).toMatchObject({
        funnel_status: "REJECT_L2_SIMILAR", folded_into_item_id: item.id,
        reject_reason: expect.stringMatching(/量化指纹.*变化对照.*正文骨架.*余弦相似度/u),
      });
      expect(calls).toEqual(scope === "concurrent commit" ? ["judge", "judge", "extractor", "extractor"] : ["judge", "extractor"]);
    } finally {
      db.close();
    }
  });
});
