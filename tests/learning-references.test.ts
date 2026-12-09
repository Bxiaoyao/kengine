import { expect, it } from "vitest";
import { learningReferences } from "../src/pipeline/learning-references.js";

it("shows verified references for the Xiaohongshu distribution introduction only", () => {
  const topic = { name: "小红书起号与推广", domain_type: "HIGH_NOISE_OPS" } as const;
  const node = { title: "拆解小红书流量分发机制与账号冷启动原理", stage: "L1" } as const;
  const references = learningReferences(topic, node);

  expect(references.map(reference => new URL(reference.url).hostname)).toEqual([
    "beian.cac.gov.cn", "developer.cloud.tencent.com", "qks.sufe.edu.cn",
  ]);
  expect(references.filter(reference => reference.clippable)).toHaveLength(2);
  expect(learningReferences(topic, { ...node, title: "完成账号注册与简介" })).toEqual([]);
  expect(learningReferences(topic, { ...node, stage: "L2" })).toEqual([]);
  expect(learningReferences({ ...topic, name: "短视频工作流" }, node)).toEqual([]);
});
