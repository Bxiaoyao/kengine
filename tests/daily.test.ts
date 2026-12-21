import { describe, expect, it } from "vitest";
import type { CurriculumNode } from "../src/db/index.js";
import { selectDailyNode } from "../src/pipeline/daily.js";

const timestamp = "2026-12-21T00:00:00.000Z";

function node(code: string, status: CurriculumNode["status"], prerequisites: string[] = []): CurriculumNode {
  const stage = code.slice(0, 2) as CurriculumNode["stage"];
  return {
    id: code, topic_id: "topic", code, stage, title: code, deliverable: "提交结果",
    prerequisite_ids: prerequisites, search_hints: [], status, order_index: Number(code.slice(3)),
  };
}

describe("daily node selection", () => {
  it("picks the earliest unfinished node whose prerequisites are mastered", () => {
    const nodes = [
      node("L1-01", "mastered"),
      node("L1-02", "active"),
      node("L2-01", "active", ["L1-02"]),
    ];

    expect(selectDailyNode(nodes)?.code).toBe("L1-02");
  });

  it("skips a locked node and a node whose prerequisite is still open", () => {
    const nodes = [
      node("L1-01", "locked"),
      node("L2-01", "active", ["L1-01"]),
      node("L2-02", "active"),
    ];

    expect(selectDailyNode(nodes)?.code).toBe("L2-02");
  });

  it("returns nothing when every available node is mastered", () => {
    expect(selectDailyNode([node("L1-01", "mastered"), node("L2-01", "mastered", ["L1-01"])])).toBeUndefined();
  });
});
