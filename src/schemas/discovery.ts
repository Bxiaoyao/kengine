import { z } from "zod";

const nonBlank = z.string().trim().min(1);

export const discoveryKindSchema = z.enum(["gap", "counterexample", "explore"]);
export const discoveryEventTypeSchema = z.enum([
  "visible", "opened", "known", "useful", "try", "skip", "pause", "undo", "hint",
]);
export const practiceKindSchema = z.enum(["FIRST", "RETEST"]);
export const practiceVerdictSchema = z.enum(["independent", "hinted", "missed", "unanswered"]);

export const discoverySourceSchema = z.strictObject({
  title: nonBlank,
  url: z.string().url().optional(),
  locator: nonBlank.optional(),
  item_id: nonBlank.optional(),
  topic_id: nonBlank.optional(),
}).refine((source) => Boolean(source.url || source.item_id), "来源需要公开链接或本地资料");

export const discoveryChoiceSchema = z.strictObject({
  id: nonBlank,
  label: nonBlank,
});

export const discoverySchema = z.strictObject({
  id: nonBlank,
  version: z.number().int().positive(),
  concept_key: nonBlank,
  aliases: z.array(nonBlank).default([]),
  kind: discoveryKindSchema,
  title: nonBlank,
  prompt: nonBlank,
  why: nonBlank,
  minutes: z.number().int().positive().max(30),
  choices: z.array(discoveryChoiceSchema).max(6).optional(),
  explanation: nonBlank,
  example: nonBlank,
  boundary: nonBlank,
  sources: z.array(discoverySourceSchema).min(1),
  practice: z.strictObject({
    prompt: nonBlank,
    hint: nonBlank,
    criteria: z.array(nonBlank).min(1).max(4),
  }),
  retest: z.strictObject({
    prompt: nonBlank,
    criteria: z.array(nonBlank).length(2),
  }),
  demo_numbers: z.boolean(),
  checked_by: nonBlank,
  checked_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/u),
}).superRefine((discovery, context) => {
  if (discovery.demo_numbers && !/演示|例子|自拟/u.test(`${discovery.explanation}\n${discovery.example}\n${discovery.boundary}`)) {
    context.addIssue({ code: "custom", message: "演示数字必须标明是演示、例子或自拟", path: ["demo_numbers"] });
  }
  if (discovery.choices && new Set(discovery.choices.map((choice) => choice.id)).size !== discovery.choices.length) {
    context.addIssue({ code: "custom", message: "选项 ID 不能重复", path: ["choices"] });
  }
});

export const discoveryCatalogSchema = z.array(discoverySchema).superRefine((items, context) => {
  const ids = new Set<string>();
  const concepts = new Set<string>();
  for (const [index, item] of items.entries()) {
    if (ids.has(item.id)) context.addIssue({ code: "custom", message: `发现 ID 重复：${item.id}`, path: [index, "id"] });
    if (concepts.has(item.concept_key)) {
      context.addIssue({ code: "custom", message: `概念键重复：${item.concept_key}`, path: [index, "concept_key"] });
    }
    ids.add(item.id);
    concepts.add(item.concept_key);
  }
});

export type DiscoveryKind = z.infer<typeof discoveryKindSchema>;
export type DiscoveryEventType = z.infer<typeof discoveryEventTypeSchema>;
export type PracticeKind = z.infer<typeof practiceKindSchema>;
export type PracticeVerdict = z.infer<typeof practiceVerdictSchema>;
export type Discovery = z.infer<typeof discoverySchema>;
export type DiscoverySource = z.infer<typeof discoverySourceSchema>;
