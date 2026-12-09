import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { openDatabase, Repository } from "../src/db/index.js";

const exec = promisify(execFile);
const quote = "固定测试集减少重复采样误差。";

it("runs the real clip and feedback commands with a loopback model fixture and exports an offline digest", async () => {
  const directory = await mkdtemp(join(tmpdir(), "kengine-cli-"));
  const modelCalls: string[] = [];
  const judgeDates: (string | null)[] = [];
  const publicationDay = new Date().toISOString().slice(0, 10);
  const server = createServer((request, response) => {
    response.setHeader("Content-Type", "application/json");
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const { model, messages } = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
        model: string; messages?: { content: string }[];
      };
      modelCalls.push(model);
      if (model === "fixture-embedding" && request.url === "/v1/embeddings") {
        response.end(JSON.stringify({
          object: "list", data: [{ object: "embedding", index: 0, embedding: [1, 0, 0] }],
          model, usage: { prompt_tokens: 18, total_tokens: 18 },
        }));
        return;
      }
      if (request.url !== "/v1/chat/completions") {
        response.writeHead(404).end();
        return;
      }
      const judge = model === "fixture-judge";
      if (judge && messages) judgeDates.push(JSON.parse(messages[1].content).document.published_at);
      const scores = { specificity: 9, novelty: 9, timeliness: 8, anti_ad: 9 };
      const knowledgeDelta = "以固定样本作为跨轮对照";
      const output = judge ? { item_type: "BLOG", scores, knowledge_delta: knowledgeDelta, limitation: null, reject_reason: null } : {
        item_type: "BLOG",
        title: "跨轮评测",
        one_line_summary: "固定评测集减少比较过程中的噪声",
        knowledge_delta: knowledgeDelta,
        candidate_claims: ["固定测试集减少重复采样误差"],
        evidence_quotes: [quote],
        scores: { ...scores, total: 8.85 },
        payload: { core_thesis: "固定测试集减少重复采样误差", key_tradeoffs: [], counter_intuitive_points: [],
          applicable_scenarios: ["多轮重复评测"], limitations_or_bias: "使用同一份测试集可能忽视分布变化" },
      };
      response.end(JSON.stringify({
        choices: [{ finish_reason: "stop", index: 0, message: { role: "assistant", content: JSON.stringify(output) } }],
        usage: { prompt_tokens: judge ? 120 : 230, completion_tokens: judge ? 44 : 100 },
      }));
    });
  });

  try {
    await new Promise<void>((done, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", done);
    });
    const endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
    const databasePath = join(directory, "kengine.sqlite");
    const outputDir = join(directory, "output");
    const clipPath = join(directory, "测试剪藏.md");
    const environment = {
      ...process.env,
      KENGINE_DB_PATH: databasePath, KENGINE_OUTPUT_DIR: outputDir,
      KENGINE_DOMAIN_BLACKLIST_PATH: join(directory, "domain_blacklist.json"),
      LLM_BASE_URL_JUDGE: endpoint, LLM_BASE_URL_EXTRACTOR: endpoint, EMBEDDING_BASE_URL: endpoint,
      LLM_API_KEY_JUDGE: "fixture", LLM_API_KEY_EXTRACTOR: "fixture", EMBEDDING_API_KEY: "fixture",
      LLM_MODEL_JUDGE: "fixture-judge", LLM_MODEL_EXTRACTOR: "fixture-extractor", EMBEDDING_MODEL: "fixture-embedding",
      LLM_JUDGE_INPUT_CNY_PER_1M_TOKENS: "2", LLM_JUDGE_OUTPUT_CNY_PER_1M_TOKENS: "4",
      LLM_EXTRACTOR_INPUT_CNY_PER_1M_TOKENS: "1", LLM_EXTRACTOR_OUTPUT_CNY_PER_1M_TOKENS: "2",
      EMBEDDING_INPUT_CNY_PER_1M_TOKENS: "1",
    };
    const cli = ["--import", "tsx", resolve("src/cli.ts")];
    await expect(exec(process.execPath, [
      ...cli, "clip", "--topic", "评测实例", "--node", "L1-01", "--file", clipPath,
    ], { env: { ...environment, EMBEDDING_MODEL: "" } })).rejects.toMatchObject({
      code: 1, stderr: expect.stringContaining("EMBEDDING_MODEL"),
    });
    expect(existsSync(databasePath)).toBe(false);
    expect(existsSync(outputDir)).toBe(false);
    expect(modelCalls).toEqual([]);
    const db = openDatabase(databasePath);
    let topicId: string;
    try {
      const repo = new Repository(db);
      topicId = repo.createTopicWithNodes({ name: "评测实例", domain_type: "OPEN_TECH" }, [
        { code: "L1-01", stage: "L1", title: "固定测试集", deliverable: "验证抽样波动" },
      ]).id;
    } finally {
      db.close();
    }
    await writeFile(clipPath, (quote + "把失败模式记录到实验日志，重新执行时使用相同的任务和输出标准。\n").repeat(12));
    const { stdout } = await exec(process.execPath, [
      ...cli, "clip", "--topic", "评测实例", "--node", "L1-01", "--file", clipPath,
      "--published-at", publicationDay,
    ], { env: environment });
    expect(stdout).toContain("保留 1 篇");
    expect(modelCalls).toEqual(["fixture-embedding", "fixture-judge", "fixture-extractor"]);
    expect(judgeDates).toEqual([`${publicationDay}T00:00:00.000Z`]);
    const [reportFile] = await readdir(outputDir);
    expect(reportFile).toMatch(/^digest-.+\.html$/u);
    const html = await readFile(join(outputDir, reportFile), "utf8");
    expect(html).toContain(quote);
    expect(html).toContain(`发布 <time datetime="${publicationDay}">${publicationDay}</time>`);

    const verified = openDatabase(databasePath);
    try {
      const repo = new Repository(verified);
      const [item] = repo.listKnowledgeItems({ topic_id: topicId });
      const runId = repo.getRawAttempt(item.raw_attempt_id)!.run_id;
      expect(repo.getRun(runId)).toMatchObject({
        prompt_tokens: 368, completion_tokens: 144, total_passed: 1,
        stage_timings_ms: expect.objectContaining({ stage5_report: expect.any(Number) }),
      });
      expect(repo.getRun(runId)?.estimated_cost_cny).toBeCloseTo(0.000864);
      await exec(process.execPath, [...cli, "feedback", "--approve-claims", item.id, "--rate", `${item.id}=useful`], { env: environment });
      expect(repo.getKnowledgeItem(item.id)?.user_rating).toBe("useful");
      expect(repo.listConfirmedClaims(item.node_id)).toHaveLength(1);
      const degradedFile = join(directory, "降级测试.md");
      await writeFile(degradedFile, quote + "整理投放窗口和账号素材，归档用户访谈、访客路径、截图清单、使用反馈和报告背景。\n".repeat(14));
      const degraded = await exec(process.execPath, [
        ...cli, "clip", "--topic", "评测实例", "--node", "L1-01", "--file", degradedFile, "--skip-embedding",
      ], { env: { ...environment, EMBEDDING_MODEL: "" } });
      expect(degraded.stdout).toContain("保留 1 篇");
      expect(degraded.stderr).toContain("已跳过嵌入和 L2 语义去重");
      expect(modelCalls.slice(3)).toEqual(["fixture-judge", "fixture-extractor"]);
      const [newItem] = repo.listKnowledgeItems({ topic_id: topicId }).filter(({ id }) => id !== item.id);
      const degradedRun = repo.getRun(repo.getRawAttempt(newItem.raw_attempt_id)!.run_id)!;
      expect(newItem.embedding).toBeNull();
      expect(degradedRun.notices).toEqual([expect.stringContaining("--skip-embedding")]);
      expect(degradedRun.stage_timings_ms).not.toHaveProperty("stage3_l2_embedding");
    } finally {
      verified.close();
    }
  } finally {
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
    await rm(directory, { recursive: true, force: true });
  }
}, 30_000);
