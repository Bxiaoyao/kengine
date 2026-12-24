import { describe, expect, it } from "vitest";
import { parseRoute, routeHash } from "./route";

describe("workbench routes", () => {
  it("keeps old topic, node and reader deep links", () => {
    expect(parseRoute("#topic-1/roadmap/node-2")).toEqual({ topicId: "topic-1", view: "roadmap", nodeId: "node-2" });
    expect(parseRoute("#topic-1/issue")).toEqual({ topicId: "topic-1", view: "issue", nodeId: undefined });
    expect(parseRoute("#topic-1/reader/item-9/issue/node-2")).toEqual({
      topicId: "topic-1", view: "reader", itemId: "item-9", from: "issue", nodeId: "node-2",
    });
  });

  it("gives discovery an unambiguous global route", () => {
    expect(parseRoute("#discover")).toEqual({ topicId: "", view: "discover" });
    expect(parseRoute("#/discover")).toEqual({ topicId: "", view: "discover" });
    expect(routeHash({ topicId: "topic-1", view: "discover" })).toBe("discover");
    expect(routeHash({ topicId: "topic-1", view: "roadmap", nodeId: "L1-01" })).toBe("topic-1/roadmap/L1-01");
    expect(parseRoute("#topic-1/reader/item-9/discover")).toEqual({
      topicId: "topic-1", view: "reader", itemId: "item-9", from: "discover", nodeId: undefined,
    });
    expect(routeHash({ topicId: "topic-1", view: "reader", itemId: "item-9", from: "discover" })).toBe("topic-1/reader/item-9/discover");
  });

  it("gives the learning review an unambiguous global route", () => {
    expect(parseRoute("#review")).toEqual({ topicId: "", view: "review" });
    expect(parseRoute("#/review")).toEqual({ topicId: "", view: "review" });
    expect(routeHash({ topicId: "topic-1", view: "review" })).toBe("review");
    expect(parseRoute("#topic-1/reader/item-9/review")).toEqual({
      topicId: "topic-1", view: "reader", itemId: "item-9", from: "review", nodeId: undefined,
    });
  });
});
