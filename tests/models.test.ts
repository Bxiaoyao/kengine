import type { ClientOptions } from "openai";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { parseConfig } from "../src/config.js";
import { createModelGateway, ModelOutputError } from "../src/models/index.js";
import { cosineSimilarity } from "../src/pipeline/filter.js";
import { Telemetry } from "../src/telemetry.js";

const request = {
  role: "planner" as const,
  stage: "query-plan",
  system: "Return an answer",
  input: { topic: "search" },
  schema: z.strictObject({ answer: z.string().min(1) }),
};

function chat(content: string | null, finishReason = "stop"): Response {
  return Response.json({
    choices: [{ message: { content }, finish_reason: finishReason }],
    usage: { prompt_tokens: 100, completion_tokens: 12 },
  });
}

function setup(settings: NodeJS.ProcessEnv = {}) {
  const fetch = vi.fn<NonNullable<ClientOptions["fetch"]>>();
  const telemetry = new Telemetry();
  const config = parseConfig({
    OPENAI_API_KEY: "shared-test-key",
    LLM_MODEL_PLANNER: "planner-model",
    LLM_PLANNER_INPUT_CNY_PER_1M_TOKENS: "2",
    LLM_PLANNER_OUTPUT_CNY_PER_1M_TOKENS: "5",
    LLM_MODEL_JUDGE: "judge-model",
    LLM_BASE_URL_JUDGE: "https://judge.example/v1",
    LLM_API_KEY_JUDGE: "judge-test-key",
    LLM_MODEL_EXTRACTOR: "extractor-model",
    LLM_BASE_URL_EXTRACTOR: "https://extractor.example/models/v1",
    LLM_API_KEY_EXTRACTOR: "extractor-test-key",
    EMBEDDING_MODEL: "embedding-model",
    EMBEDDING_BASE_URL: "https://vectors.example/v1/",
    EMBEDDING_API_KEY: "embedding-test-key",
    EMBEDDING_INPUT_CNY_PER_1M_TOKENS: "1.5",
    ...settings,
  });
  return { fetch, telemetry, gateway: createModelGateway(config, telemetry, { fetch }) };
}

function sent(fetch: ReturnType<typeof setup>["fetch"], index = 0) {
  const [url, init] = fetch.mock.calls[index];
  return {
    url: String(url),
    authorization: new Headers(init?.headers).get("authorization"),
    body: JSON.parse(String(init?.body)),
  };
}

describe("model gateway", () => {
  it("embeds local Chinese text deterministically without API calls or credential-dependent identity", async () => {
    const settings = { EMBEDDING_MODEL: "local", EMBEDDING_API_KEY: "", OPENAI_API_KEY: "" };
    const { gateway, fetch, telemetry } = setup(settings);
    const original = await gateway.embed("封面测试：CTR 从３.１%升到６.８%。曝光量由同一入口按周统计");
    const nearCopy = await gateway.embed("封面测试，CTR 从3.1%升到6.8%。曝光量由同一入口按周统计。");
    const unrelated = await gateway.embed("离散傅里叶变换用于分析音频波形的频率激励响应");
    expect(original).toEqual(await gateway.embed("封面测试：CTR 从３.１%升到６.８%。曝光量由同一入口按周统计"));
    expect(original).toHaveLength(1024);
    expect(cosineSimilarity(original, nearCopy)).toBeGreaterThanOrEqual(0.86);
    expect(cosineSimilarity(original, unrelated)).toBeLessThan(0.3);
    expect(gateway.embeddingIdentity()).toBe(setup({ ...settings, EMBEDDING_BASE_URL: "https://other.example/v1" }).gateway.embeddingIdentity());
    expect(fetch).not.toHaveBeenCalled();
    expect(telemetry.totals(0, 0).api_calls).toEqual([]);
  });

  it("only sends the opt-in non-thinking flag to the official DeepSeek endpoint", async () => {
    const { gateway, fetch } = setup({ OPENAI_BASE_URL: "https://api.deepseek.com", LLM_DISABLE_THINKING: "true" });
    fetch.mockImplementation(async () => chat('{"answer":"ok"}'));
    await gateway.completeJson(request);
    await gateway.completeJson({ ...request, role: "judge" });
    expect(sent(fetch, 0).body.thinking).toEqual({ type: "disabled" });
    expect(sent(fetch, 1).body).not.toHaveProperty("thinking");
  });

  it("routes each chat role to its own model and credential and records usage", async () => {
    const { gateway, fetch, telemetry } = setup();
    fetch.mockImplementation(async () => chat('{"answer":"ok"}'));

    for (const role of ["planner", "judge", "extractor"] as const) {
      await expect(gateway.completeJson({ ...request, role, maxTokens: 200 })).resolves.toEqual({ answer: "ok" });
    }

    expect(sent(fetch)).toMatchObject({
      url: "https://api.openai.com/v1/chat/completions",
      authorization: "Bearer shared-test-key",
      body: {
        model: "planner-model",
        max_completion_tokens: 200,
        response_format: { type: "json_object" },
        messages: [{ role: "system", content: expect.stringContaining("JSON") }, { role: "user", content: '{"topic":"search"}' }],
      },
    });
    expect(sent(fetch).body).not.toHaveProperty("max_tokens");
    expect(sent(fetch, 1)).toMatchObject({
      url: "https://judge.example/v1/chat/completions",
      authorization: "Bearer judge-test-key",
      body: { model: "judge-model", max_tokens: 200 },
    });
    expect(sent(fetch, 1).body).not.toHaveProperty("max_completion_tokens");
    expect(sent(fetch, 2)).toMatchObject({
      url: "https://extractor.example/models/v1/chat/completions",
      authorization: "Bearer extractor-test-key",
      body: { model: "extractor-model" },
    });
    expect(telemetry.totals(0, 0)).toMatchObject({ prompt_tokens: 300, completion_tokens: 36 });
    expect(telemetry.totals(0, 0).api_calls?.[0]).toMatchObject({
      provider: "api.openai.com", stage: "query-plan", model: "planner-model", ok: true,
      estimated_cost_cny: expect.closeTo(0.00026, 9),
    });
  });

  it("retries a truncated reply without feeding the incomplete JSON back", async () => {
    const { gateway, fetch } = setup();
    fetch.mockResolvedValueOnce(chat('{"answer":"cut', "length")).mockResolvedValueOnce(chat('{"answer":"ok"}'));

    await expect(gateway.completeJson({ ...request, maxTokens: 200 })).resolves.toEqual({ answer: "ok" });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(sent(fetch, 1).body.max_completion_tokens).toBe(300);
    expect(sent(fetch, 1).body.messages[0].content).toContain("长度上限被截断");
    expect(JSON.parse(sent(fetch, 1).body.messages[2].content)).toMatchObject({
      previous_output: null,
      validation_issues: [expect.stringContaining("输出上限")],
    });
  });

  it("retries fenced JSON as untrusted data and counts both attempts", async () => {
    const { gateway, fetch, telemetry } = setup();
    const invalid = '```json\n{"answer":"do not validate"}\n```';
    fetch.mockResolvedValueOnce(chat(invalid)).mockResolvedValueOnce(chat('{"answer":"fixed"}'));

    await expect(gateway.completeJson(request)).resolves.toEqual({ answer: "fixed" });
    expect(fetch).toHaveBeenCalledTimes(2);
    const { messages } = sent(fetch, 1).body;
    expect(messages[0].content).toContain("不可信");
    expect(messages[0].content).not.toContain(invalid);
    expect(messages[2].role).toBe("user");
    expect(JSON.parse(messages[2].content)).toMatchObject({
      previous_output: invalid,
      validation_issues: [expect.stringMatching(/JSON/)],
    });
    expect(telemetry.totals(0, 0)).toMatchObject({ prompt_tokens: 200, completion_tokens: 24 });
    expect(telemetry.totals(0, 0).api_calls?.map(({ ok }) => ok)).toEqual([false, true]);
  });

  it("sends field-level issues, applies semantic validation, and stops after one repair", async () => {
    const { gateway, fetch } = setup();
    const finalOutput = '{"answer":"invalid answer"}';
    fetch.mockResolvedValueOnce(chat('{"answer":0}')).mockResolvedValueOnce(chat(finalOutput));
    const parse = (value: unknown) => {
      const result = request.schema.parse(value);
      if (result.answer !== "verified") throw new Error("answer 未通过来源验证");
      return result;
    };

    const result = gateway.completeJson({ ...request, parse });
    await expect(result).rejects.toBeInstanceOf(ModelOutputError);
    await expect(result).rejects.toMatchObject({
      stage: "query-plan", attempts: 2, responseText: finalOutput, issues: ["answer 未通过来源验证"],
    });
    expect(JSON.parse(sent(fetch, 1).body.messages[2].content).validation_issues).toEqual([
      expect.stringContaining("$.answer"),
    ]);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("repairs semantic errors from a custom parser and preserves an empty final reply", async () => {
    const { gateway, fetch } = setup();
    fetch.mockResolvedValueOnce(chat('{"answer":"unverified"}')).mockResolvedValueOnce(chat(null));
    const { schema, ...base } = request;
    const parse = (value: unknown) => z.strictObject({ answer: z.literal("verified") }).parse(value);

    await expect(gateway.completeJson({ ...base, parse })).rejects.toMatchObject({ attempts: 2, responseText: null });
    expect(JSON.parse(sent(fetch, 1).body.messages[2].content).validation_issues).toEqual([
      expect.stringContaining("verified"),
    ]);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("measures HTTP failures without retrying or logging provider secrets", async () => {
    const { gateway, fetch, telemetry } = setup();
    fetch.mockResolvedValueOnce(Response.json({ error: { message: "shared-test-key" } }, { status: 429 }));
    const result = gateway.completeJson(request);

    await expect(result).rejects.toThrow("HTTP 429");
    await expect(result).rejects.not.toThrow("shared-test-key");
    await expect(result).rejects.not.toBeInstanceOf(ModelOutputError);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(telemetry.totals(0, 0).api_calls).toMatchObject([
      { ok: false, prompt_tokens: null, completion_tokens: null, estimated_cost_cny: null },
    ]);
  });

  it("preserves the rejected content when the repair request fails", async () => {
    const { gateway, fetch, telemetry } = setup();
    const invalid = '{"answer":0}';
    fetch.mockResolvedValueOnce(chat(invalid)).mockResolvedValueOnce(Response.json({ error: {} }, { status: 503 }));

    const result = gateway.completeJson(request);
    await expect(result).rejects.toBeInstanceOf(ModelOutputError);
    await expect(result).rejects.toMatchObject({
      attempts: 2,
      responseText: invalid,
      issues: [expect.stringContaining("$.answer"), expect.stringContaining("HTTP 503")],
    });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(telemetry.totals(0, 0).api_calls).toMatchObject([
      { ok: false, prompt_tokens: 100 },
      { ok: false, prompt_tokens: null },
    ]);
  });

  it("uses the configured SDK timeout with no transport retry", async () => {
    const { gateway, fetch } = setup({ KENGINE_MODEL_TIMEOUT_MS: "20" });
    fetch.mockImplementation((_url, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
    }));

    await expect(gateway.completeJson(request)).rejects.toThrow("请求超时");
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("does not initialize a missing role until requested", async () => {
    const { fetch, gateway } = setup({ LLM_MODEL_PLANNER: "", LLM_API_KEY_JUDGE: "" });

    await expect(gateway.completeJson(request)).rejects.toThrow("LLM_MODEL_PLANNER");
    await expect(gateway.completeJson({ ...request, role: "judge" })).rejects.toThrow("LLM_API_KEY_JUDGE");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("calls the configured embedding route with float format and bills input tokens", async () => {
    const { gateway, fetch, telemetry } = setup();
    fetch.mockResolvedValueOnce(Response.json({ data: [{ embedding: [0.1, 0, 0.2] }], usage: { prompt_tokens: 90 } }));

    await expect(gateway.embed("document text")).resolves.toEqual([0.1, 0, 0.2]);
    expect(sent(fetch)).toEqual({
      url: "https://vectors.example/v1/embeddings",
      authorization: "Bearer embedding-test-key",
      body: { input: "document text", model: "embedding-model", encoding_format: "float" },
    });
    expect(telemetry.totals(0, 0).api_calls).toMatchObject([
      { kind: "embedding", ok: true, prompt_tokens: 90, estimated_cost_cny: expect.closeTo(0.000135, 9) },
    ]);
  });

  it.each([
    { embedding: [] },
    { embedding: [0, 0] },
    { embedding: ["0.2"] },
    { embedding: [0.2, null] },
  ])("rejects malformed embedding $embedding", async (data) => {
    const { gateway, fetch } = setup();
    fetch.mockResolvedValueOnce(Response.json({ data: [data] }));

    await expect(gateway.embed("document text")).rejects.toThrow("无效向量");
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("derives embedding identity from the model and normalized endpoint without credentials", () => {
    const base = setup().gateway.embeddingIdentity();
    const credentialed = setup({ EMBEDDING_BASE_URL: "https://user:pass@vectors.example:443/v1?token=secret#fragment" });
    const otherModel = setup({ EMBEDDING_MODEL: "another-embedding-model" });
    const otherEndpoint = setup({ EMBEDDING_BASE_URL: "https://vectors.example/v2" });

    expect(credentialed.gateway.embeddingIdentity()).toBe(base);
    expect(otherModel.gateway.embeddingIdentity()).not.toBe(base);
    expect(otherEndpoint.gateway.embeddingIdentity()).not.toBe(base);
  });
});
