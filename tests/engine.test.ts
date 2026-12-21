import { describe, expect, it } from "vitest";
import { parseConfig } from "../src/config.js";
import { openDatabase, Repository } from "../src/db/index.js";
import { ModelOutputError, type ModelGateway } from "../src/models/index.js";
import { executeRun } from "../src/pipeline/engine.js";
import { routeClip } from "../src/pipeline/routing.js";
import type { RawCandidate } from "../src/schemas/index.js";
import { Telemetry } from "../src/telemetry.js";

const established = "固定评测集可以减少重跑时的抽样波动";
const introduction = `${established}。按错误类型逐项核对标注，对照历史结果并复现实验用例。`;
const cleaned = "人机交互采用选择性快照，比较不同窗口条件下的人工回访质量。";
const known = "归档之前整理记录顺序，便于在失败场景重查数据和对照配置。";
const broken = "音频采样需要记录硬件型号，分析混响、失真表现和输出文件的格式。";

function article(path: string, title: string, excerpt: string): RawCandidate {
  return {
    url: `https://example.com/${path}`, title, snippet: excerpt, source_adapter: "fixture",
    raw_content: excerpt.repeat(30),
  };
}

describe("end-to-end filtering and audit", () => {
  it("keeps the first card, folds a similar article, uses confirmed claims, and isolates model failure", async () => {
    const db = openDatabase(":memory:");
    try {
      const repo = new Repository(db);
      const topic = repo.createTopicWithNodes({ name: "评测", domain_type: "OPEN_TECH" }, [
        { code: "L1-01", stage: "L1", title: "运行评测", deliverable: "提交对照报告" },
        { code: "L1-02", stage: "L1", title: "音频采样", deliverable: "提交失真报告", search_hints: ["硬件型号"] },
      ]);
      const [node, audio] = repo.listNodes(topic.id);
      expect(routeClip([node, audio], "采样日志", broken)?.id).toBe(audio.id);
      const calls: string[] = [];
      const mock: ModelGateway = {
        embeddingIdentity: () => "fixture:test",
        async embed(text) {
          if (text.startsWith("旧观点")) return [0, 1, 0];
          if (text.startsWith("坏模型")) return [0, 0, 1];
          return [1, 0, 0];
        },
        async completeJson(request) {
          const input = JSON.stringify(request.input);
          if (request.role === "judge") {
            calls.push(input);
            if (input.includes("坏模型")) throw new ModelOutputError(request.stage, 2, "{bad json", ["Invalid JSON"]);
            return request.schema!.parse({
              item_type: "BLOG",
              scores: { specificity: 9, novelty: input.includes("旧观点") ? 3 : 9, timeliness: 8, anti_ad: 9 },
              knowledge_delta: "添加可重复的错误归因",
              limitation: null,
              reject_reason: input.includes("旧观点") ? "同类实验已确认" : null,
            });
          }
          const response = {
            item_type: "BLOG",
            title: "评测方法",
            one_line_summary: established,
            knowledge_delta: "添加可重复的错误归因",
            candidate_claims: [established],
            evidence_quotes: [introduction],
            scores: { specificity: 9, novelty: 9, timeliness: 8, anti_ad: 9, total: 8.85 },
            payload: { core_thesis: established, key_tradeoffs: [], counter_intuitive_points: [], applicable_scenarios: [], limitations_or_bias: "样本范围有限" },
          };
          return request.parse ? request.parse(response) : request.schema!.parse(response);
        },
      };
      const context = {
        repo,
        config: parseConfig({ MAX_RESULTS_PER_DOMAIN: "20" }),
        models: mock, blacklist: new Set(["spam.example.com"]), log: () => undefined,
      };
      const original = {
        ...article("guide", "评测方法", introduction),
        raw_content: `# 对照方案\n${introduction.repeat(700)}\n## 结论\n保持固定的任务分布。`,
      };
      const first = await executeRun({ topic, node }, { ...context, telemetry: new Telemetry() }, async (run) => {
        const frontier = repo.addSearchFrontier({
          node_id: node.id, run_id: run.id, query_hash: "fixture", query_text: "检索评测",
          intent_type: "BLOG", adapter_name: "fixture", results_fetched: 1,
        });
        return [
          { candidate: { ...original, raw_content: undefined }, acquired: { ok: false, reason: "无正文的重复来源" } },
          { candidate: original, frontierId: frontier.id },
          { candidate: article("forbidden", "失效来源", ""), acquired: { ok: false, reason: "HTTP 403" } },
          { candidate: article("timeout", "超时来源", ""), acquired: { ok: false, reason: "抓取超时" } },
        ];
      });
      expect(first).toMatchObject({ total_fetched: 4, total_passed: 1 });
      const [saved, duplicate, forbidden, timeout] = repo.listRawAttempts(first.id);
      expect(saved.raw_markdown!.length).toBeGreaterThan(30_000);
      expect(duplicate.funnel_status).toBe("REJECT_L1_DUPLICATE");
      expect(forbidden).toMatchObject({ funnel_status: "FETCH_FAILED", reject_reason: "HTTP 403" });
      expect(timeout).toMatchObject({ funnel_status: "FETCH_FAILED", reject_reason: "抓取超时" });
      const excerpt = JSON.parse(calls[0]).document.markdown as string;
      expect(excerpt.length).toBeLessThanOrEqual(8_000);
      expect(excerpt).toContain("# 对照方案");
      expect(excerpt).toContain("## 结论");
      const [item] = repo.listKnowledgeItems({ run_id: first.id });
      expect(repo.listSearchFrontiers(node.id)[0].results_passed).toBe(1);
      expect(repo.confirmClaimsForItems([item.id])).toBe(1);

      const second = await executeRun({ topic, node }, { ...context, telemetry: new Telemetry() }, async () => [
        { candidate: { ...original, url: `${original.url}?utm_source=round2` } },
        { candidate: article("rewrite", "换壳", cleaned) },
        { candidate: article("low-delta", "旧观点", known) },
        { candidate: article("model-failure", "坏模型", broken) },
        { candidate: { ...original, url: "https://spam.example.com/offer", raw_content: undefined } },
        { candidate: { ...original, url: "clip:short", source_adapter: "manual", raw_content: "过短" } },
      ]);
      expect(second.total_passed).toBe(0);
      expect(repo.listRawAttempts(second.id).map(({ funnel_status }) => funnel_status)).toEqual([
        "REJECT_L1_DUPLICATE", "REJECT_L2_SIMILAR", "REJECT_L3_LOW_DELTA", "PROCESSING_FAILED", "REJECT_L0_SPAM", "FETCH_FAILED",
      ]);
      expect(repo.getKnowledgeItem(item.id)?.related_urls).toEqual(["https://example.com/rewrite"]);
      expect(repo.listDeadLetters(second.id)).toMatchObject([{ attempts: 2, response_text: "{bad json" }]);
      expect(calls).toHaveLength(3);
      expect(calls[1]).toContain(established);
    } finally {
      db.close();
    }
  });
});
