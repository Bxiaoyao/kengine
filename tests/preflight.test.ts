import { describe, expect, it } from "vitest";
import { parseConfig } from "../src/config.js";
import { assertCommandConfig } from "../src/pipeline/preflight.js";

const chat = {
  OPENAI_API_KEY: "local-test-value",
  LLM_MODEL_PLANNER: "plan",
  LLM_MODEL_JUDGE: "judge",
  LLM_MODEL_EXTRACTOR: "extract",
};

describe("command configuration preflight", () => {
  it("requires only the planner and an eligible search source for cold init", () => {
    const config = parseConfig({ LLM_MODEL_PLANNER: "plan", OPENAI_API_KEY: "test-key", GITHUB_TOKEN: "test-github" });
    expect(() => assertCommandConfig(config, "init", { domainType: "OPEN_TECH" })).not.toThrow();
    expect(() => assertCommandConfig(config, "init", { domainType: "HIGH_NOISE_OPS" })).toThrow("TAVILY_API_KEY / BOCHA_API_KEY / SERPER_API_KEY");
    expect(() => assertCommandConfig(config, "init", { domainType: "HIGH_NOISE_OPS" })).not.toThrow("GITHUB_TOKEN");
  });

  it("checks all required run settings and relaxes only embedding for explicit skip", () => {
    const config = parseConfig({ ...chat, TAVILY_API_KEY: "test-tavily" });
    expect(() => assertCommandConfig(config, "run")).toThrow("EMBEDDING_MODEL");
    expect(() => assertCommandConfig(config, "run", { skipEmbedding: true })).not.toThrow();
    const unconfigured = parseConfig({});
    expect(() => assertCommandConfig(unconfigured, "run", { skipEmbedding: true })).toThrow(/LLM_MODEL_PLANNER[\s\S]+LLM_MODEL_JUDGE[\s\S]+LLM_MODEL_EXTRACTOR[\s\S]+TAVILY_API_KEY/);
    expect(() => assertCommandConfig(unconfigured, "run", { skipEmbedding: true })).not.toThrow("EMBEDDING_MODEL");
  });

  it("allows clip without a planner or search key but still checks judge and extractor", () => {
    const config = parseConfig({ LLM_MODEL_JUDGE: "judge", LLM_MODEL_EXTRACTOR: "extract", OPENAI_API_KEY: "test-key" });
    expect(() => assertCommandConfig(config, "clip")).toThrow("EMBEDDING_MODEL");
    expect(() => assertCommandConfig(config, "clip", { skipEmbedding: true })).not.toThrow();
    expect(() => assertCommandConfig(parseConfig({}), "clip", { skipEmbedding: true })).toThrow("LLM_API_KEY_EXTRACTOR");
  });

  it("requires a provider-specific key for a different origin and reports no values", () => {
    const config = parseConfig({ ...chat, TAVILY_API_KEY: "test-tavily", EMBEDDING_MODEL: "embed", EMBEDDING_BASE_URL: "https://vectors.example/v1" });
    expect(() => assertCommandConfig(config, "run")).toThrow("EMBEDDING_API_KEY");
    expect(() => assertCommandConfig(config, "run")).not.toThrow("local-test-value");
    expect(() => assertCommandConfig(config, "run")).not.toThrow("vectors.example");
    config.models.embedding.apiKey = "test-vector-key";
    expect(() => assertCommandConfig(config, "run")).not.toThrow();
  });
});
