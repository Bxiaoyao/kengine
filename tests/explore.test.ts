import { describe, expect, it } from "vitest";
import { discoveryCatalogSchema, discoverySchema } from "../src/schemas/discovery.js";
import { trialDiscoveries } from "../src/pipeline/explore/catalog.js";
import { addShanghaiDays, shanghaiDay } from "../src/pipeline/explore/day.js";
import { selectDiscoveries } from "../src/pipeline/explore/select.js";

describe("discovery catalog and selection", () => {
  it("accepts the trial catalog and rejects missing sources, unlabeled demo numbers, and duplicate concepts", () => {
    expect(trialDiscoveries).toHaveLength(7);
    expect(discoveryCatalogSchema.parse(trialDiscoveries)).toHaveLength(7);
    const sample = trialDiscoveries[0]!;
    expect(discoverySchema.safeParse({ ...sample, sources: [] }).success).toBe(false);
    expect(discoverySchema.safeParse({
      ...sample, demo_numbers: true, explanation: "没有标明数字性质", example: "继续演算", boundary: "仍需核对",
    }).success).toBe(false);
    expect(discoveryCatalogSchema.safeParse([sample, { ...sample, id: "trial-dup" }]).success).toBe(false);
    expect(selectDiscoveries([], { knownConceptKeys: new Set(), pausedKinds: new Set(), assignedIds: new Set(), shownDays: new Map() }, "2026-12-23", 1)).toEqual([]);
  });

  it("replays the same day and skips known or already assigned questions", () => {
    const signals = {
      knownConceptKeys: new Set<string>(),
      pausedKinds: new Set<"gap" | "counterexample" | "explore">(),
      assignedIds: new Set<string>(),
      shownDays: new Map<string, string>(),
    };
    const first = selectDiscoveries(trialDiscoveries, signals, "2026-12-23", 1);
    const again = selectDiscoveries(trialDiscoveries, signals, "2026-12-23", 1);
    expect(first).toEqual(again);
    expect(first).toHaveLength(1);
    const known = selectDiscoveries(trialDiscoveries, {
      ...signals, knownConceptKeys: new Set([first[0]!.discovery.concept_key]),
    }, "2026-12-23", 1);
    expect(known[0]?.discovery.concept_key).not.toBe(first[0]!.discovery.concept_key);
    const exhausted = selectDiscoveries(trialDiscoveries, {
      ...signals, assignedIds: new Set(trialDiscoveries.map((item) => item.id)),
    }, "2026-12-30", 1);
    expect(exhausted).toEqual([]);
  });

  it("uses Shanghai calendar days for delayed retests", () => {
    expect(shanghaiDay(new Date("2026-12-22T16:30:00.000Z"))).toBe("2026-12-23");
    expect(addShanghaiDays("2026-12-23", 7)).toBe("2026-12-30");
  });
});
