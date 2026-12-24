import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig, parseConfig } from "../src/config.js";

describe("configuration", () => {
  it("uses local paths and leaves unconfigured model prices unknown", () => {
    const config = parseConfig({ OPENAI_API_KEY: " " });
    expect(config.databasePath).toBe(resolve("data/kengine.sqlite"));
    expect(config.maxResultsPerDomain).toBe(2);
    expect(config.allowedHosts).toEqual([]);
    expect(config.discoveryEnabled).toBe(true);
    expect(config.jina).toMatchObject({ enabled: true, timeoutMs: 5_000 });
    expect(config.models.planner).toEqual({
      baseURL: "https://api.openai.com/v1",
      apiKey: undefined,
      model: undefined,
      inputCnyPerMillionTokens: undefined,
      outputCnyPerMillionTokens: undefined,
    });
  });

  it("allows role overrides and distinguishes zero from an unknown price", () => {
    const config = parseConfig({
      KENGINE_DB_PATH: ":memory:",
      OPENAI_API_KEY: "shared-test-key",
      OPENAI_BASE_URL: "https://shared.example/v1",
      LLM_API_KEY_JUDGE: "judge-test-key",
      LLM_BASE_URL_JUDGE: "http://127.0.0.1:4001/v1",
      LLM_MODEL_JUDGE: "judge-model",
      LLM_JUDGE_INPUT_CNY_PER_1M_TOKENS: "0",
      LLM_JUDGE_OUTPUT_CNY_PER_1M_TOKENS: "3.25",
      TAVILY_CNY_PER_1K_REQUESTS: "21.5",
    });
    expect(config.databasePath).toBe(":memory:");
    expect(config.models.planner.apiKey).toBe("shared-test-key");
    expect(config.models.planner.baseURL).toBe("https://shared.example/v1");
    expect(config.models.judge).toEqual({
      apiKey: "judge-test-key",
      baseURL: "http://127.0.0.1:4001/v1",
      model: "judge-model",
      inputCnyPerMillionTokens: 0,
      outputCnyPerMillionTokens: 3.25,
    });
    expect(config.search.tavily.cnyPerThousandRequests).toBe(21.5);
  });

  it("reads .env without modifying process state and prefers the process environment", () => {
    const directory = mkdtempSync(join(tmpdir(), "kengine-config-"));
    try {
      writeFileSync(join(directory, ".env"), "KENGINE_DB_PATH=local/db.sqlite\nLLM_MODEL_PLANNER=file-model\n");
      const config = loadConfig(directory, { LLM_MODEL_PLANNER: "env-model" });
      expect(config.databasePath).toBe(join(directory, "local", "db.sqlite"));
      expect(config.models.planner.model).toBe("env-model");
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("scopes the shared API key to the shared endpoint origin", () => {
    const config = parseConfig({
      OPENAI_API_KEY: "shared-test-key",
      OPENAI_BASE_URL: "https://shared.example/v1",
      LLM_BASE_URL_JUDGE: "https://other.example/v1",
      EMBEDDING_BASE_URL: "https://shared.example/embedding",
    });
    expect(config.models.judge.apiKey).toBeUndefined();
    expect(config.models.embedding.apiKey).toBe("shared-test-key");
  });

  it.each([
    { LLM_JUDGE_INPUT_CNY_PER_1M_TOKENS: "-1" },
    { KENGINE_FETCH_TIMEOUT_MS: "0" },
    { LLM_BASE_URL_PLANNER: "file:///tmp/provider" },
    { KENGINE_ALLOWED_HOSTS: "www.xiwu.site,bad host" },
  ])("reports invalid settings by name (%j)", (settings) => {
    expect(() => parseConfig(settings)).toThrow(Object.keys(settings)[0]);
  });

  it("parses extra workbench hosts for reverse-proxy deployment", () => {
    expect(parseConfig({ KENGINE_ALLOWED_HOSTS: " www.xiwu.site, xiwu.site, www.xiwu.site " }).allowedHosts)
      .toEqual(["www.xiwu.site", "xiwu.site"]);
  });

  it("can turn off the discovery pages without changing other settings", () => {
    expect(parseConfig({ KENGINE_DISCOVERY: "false" }).discoveryEnabled).toBe(false);
    expect(parseConfig({ KENGINE_DISCOVERY: "true" }).discoveryEnabled).toBe(true);
  });
});
