import { z } from "zod";
import { learningStageSchema, scoresSchema } from "./pipeline.js";
import { comprehensionQuizSchema, interactiveExhibitSchema, readerAnnotationsSchema } from "./reader.js";

const nonBlank = z.string().trim().min(1);
const textOrJoined = z.preprocess((value) => {
  if (Array.isArray(value)) return value.map(String).map((part) => part.trim()).filter(Boolean).join("；");
  return value;
}, nonBlank);

const sharedFields = {
  title: nonBlank,
  one_line_summary: nonBlank,
  knowledge_delta: nonBlank,
  candidate_claims: z.array(nonBlank).min(1).max(3),
  evidence_quotes: z.array(z.string().refine((quote) => quote.trim().length > 0, "逐字引文不能为空")).min(1),
  scores: scoresSchema,
  annotations: readerAnnotationsSchema.nullish(),
  interactive_exhibit: interactiveExhibitSchema.nullish(),
  quiz: comprehensionQuizSchema.nullish(),
};

export const tutorialPayloadSchema = z.strictObject({
  target_stage: learningStageSchema,
  prerequisites: z.array(nonBlank),
  estimated_read_mins: z.number().int().positive(),
  core_concepts: z.array(z.object({ term: nonBlank, plain_explanation: nonBlank })),
  actionable_steps: z.array(z.object({
    step_no: z.number().int().positive(),
    action: nonBlank,
    pitfall_warning: nonBlank.optional(),
  })).min(1),
  verification_task: nonBlank,
});

export const blogPayloadSchema = z.strictObject({
  core_thesis: nonBlank,
  key_tradeoffs: z.array(z.object({ option_a: nonBlank, option_b: nonBlank, verdict: nonBlank })),
  counter_intuitive_points: z.array(nonBlank),
  applicable_scenarios: z.array(nonBlank),
  limitations_or_bias: textOrJoined,
});

export const caseStudyPayloadSchema = z.strictObject({
  background_context: nonBlank,
  tools_and_stack: z.array(nonBlank),
  quantified_metrics: z.array(nonBlank).min(1),
  workflow_steps: z.array(z.object({
    phase: nonBlank,
    detail: nonBlank,
    key_param: nonBlank.optional(),
  })).min(3),
  mermaid_diagram: nonBlank.optional(),
  adaptation_hint: nonBlank,
});

export const knowledgeEnvelopeSchema = z.discriminatedUnion("item_type", [
  z.strictObject({ ...sharedFields, item_type: z.literal("TUTORIAL"), payload: tutorialPayloadSchema }),
  z.strictObject({ ...sharedFields, item_type: z.literal("BLOG"), payload: blogPayloadSchema }),
  z.strictObject({ ...sharedFields, item_type: z.literal("CASE_STUDY"), payload: caseStudyPayloadSchema }),
]);

export type KnowledgeEnvelope = z.infer<typeof knowledgeEnvelopeSchema>;
export type TutorialPayload = z.infer<typeof tutorialPayloadSchema>;
export type BlogPayload = z.infer<typeof blogPayloadSchema>;
export type CaseStudyPayload = z.infer<typeof caseStudyPayloadSchema>;
