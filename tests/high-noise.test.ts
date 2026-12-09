import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JSDOM } from "jsdom";
import { expect, it } from "vitest";
import { replayHighNoise } from "./fixtures/high-noise-replay.js";

it("replays ten high-noise Chinese results through the search adapter, funnel, model API and digest", async () => {
  const directory = await mkdtemp(join(tmpdir(), "kengine-digest-replay-"));
  try {
    const { report, path, anchorSearches, rawHits } = await replayHighNoise(directory);
    expect(anchorSearches).toBeGreaterThan(0);
    expect(rawHits).toBe(10);
    expect(report.run).toMatchObject({ total_fetched: 9, total_passed: 3, search_api_calls: 4 });
    expect(report.attempts).toHaveLength(9);
    expect(report.run.prompt_tokens).toBeGreaterThan(0);
    expect(report.run.api_calls.length).toBeGreaterThan(4);
    expect(report.items.map(({ item_type }) => item_type).sort()).toEqual(["BLOG", "CASE_STUDY", "TUTORIAL"]);
    expect(report.attempts.map(({ funnel_status }) => funnel_status)).toEqual(expect.arrayContaining([
      "REJECT_L0_SPAM", "REJECT_L1_DUPLICATE", "REJECT_L2_SIMILAR", "REJECT_L3_LOW_DELTA", "PROCESSING_FAILED",
    ]));
    expect(report.attempts.find(({ title }) => title === "封面对照转载")?.reject_reason).toContain("SimHash");
    expect(report.attempts.find(({ title }) => title === "复用已知口径")?.reject_reason).toContain("现有账本");
    const dom = new JSDOM(await readFile(path, "utf8"));
    try {
      const document = dom.window.document;
      expect(document.querySelectorAll("[data-item-type]")).toHaveLength(3);
      expect(document.querySelector("svg.flow-graph")?.textContent).toContain("视频抽帧");
      expect(document.querySelector("script")).toBeNull();
      expect(document.body.textContent).toContain("离线回放");
    } finally {
      dom.window.close();
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
