import { describe, expect, it } from "vitest";
import { Telemetry } from "../src/telemetry.js";

describe("run telemetry", () => {
  it("adds request and token costs and counts retries independently", async () => {
    const telemetry = new Telemetry();
    await telemetry.stage("stage0", async () => {
      await telemetry.track({
        kind: "search", stage: "stage0", provider: "search", cnyPerThousandRequests: 20,
      }, async () => []);
      const chat = {
        kind: "chat", stage: "stage0", provider: "example", model: "planner",
        inputCnyPerMillionTokens: 5, outputCnyPerMillionTokens: 10,
      } as const;
      await expect(telemetry.track(chat, async (report) => {
        report({ promptTokens: 1_000, completionTokens: 200 });
        throw new Error("validation");
      })).rejects.toThrow("validation");
      await telemetry.track(chat, async (report) => report({ promptTokens: 1_500, completionTokens: 300 }));
    });
    const totals = telemetry.totals(4, 1);
    expect(totals).toMatchObject({ total_fetched: 4, total_passed: 1, search_api_calls: 1, prompt_tokens: 2_500, completion_tokens: 500 });
    expect(totals.estimated_cost_cny).toBeCloseTo(0.0375);
    expect(totals.api_calls?.map(({ ok }) => ok)).toEqual([true, false, true]);
    expect(totals.stage_timings_ms).toHaveProperty("stage0");
  });

  it("retains known counts when usage or prices are absent", async () => {
    const telemetry = new Telemetry();
    await telemetry.track({ kind: "fetch", stage: "stage2", provider: "web" }, async () => true);
    await telemetry.track({ kind: "embedding", stage: "stage3", provider: "example" }, async (report) => {
      report({ promptTokens: 50 });
    });
    expect(telemetry.totals(1, 0)).toMatchObject({ estimated_cost_cny: null, prompt_tokens: 50 });
  });

  it("bills failed search and reader calls as zero", async () => {
    const telemetry = new Telemetry();
    await expect(telemetry.track({
      kind: "search", provider: "bocha", stage: "stage2_search", cnyPerThousandRequests: 36,
    }, async () => {
      throw new Error("HTTP 429");
    })).rejects.toThrow("HTTP 429");
    await expect(telemetry.track({
      kind: "reader", provider: "jina", stage: "acquisition", cnyPerThousandRequests: 7,
    }, async () => {
      throw new Error("fetch failed");
    })).rejects.toThrow("fetch failed");
    expect(telemetry.totals(0, 0).api_calls).toEqual([
      expect.objectContaining({ kind: "search", ok: false, estimated_cost_cny: 0 }),
      expect.objectContaining({ kind: "reader", ok: false, estimated_cost_cny: 0 }),
    ]);
    expect(telemetry.totals(0, 0).estimated_cost_cny).toBe(0);
  });
});
