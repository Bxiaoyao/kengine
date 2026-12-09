import { z } from "zod";

export const domainTypeSchema = z.enum(["OPEN_TECH", "HIGH_NOISE_OPS", "CREATIVE_WORKFLOW"]);
export const learningStageSchema = z.enum(["L1", "L2", "L3", "L4"]);
export const nodeStatusSchema = z.enum(["locked", "active", "mastered"]);
export const itemTypeSchema = z.enum(["TUTORIAL", "BLOG", "CASE_STUDY"]);
export const userRatingSchema = z.enum(["unrated", "useful", "meh", "trash"]);
export const funnelStatusSchema = z.enum([
  "PASSED",
  "FETCH_FAILED",
  "REJECT_L0_SPAM",
  "REJECT_L1_DUPLICATE",
  "REJECT_L2_SIMILAR",
  "REJECT_L3_LOW_DELTA",
  "PROCESSING_FAILED",
  "EXTRACTION_FAILED",
]);

export type DomainType = z.infer<typeof domainTypeSchema>;
export type LearningStage = z.infer<typeof learningStageSchema>;
export type NodeStatus = z.infer<typeof nodeStatusSchema>;
export type ItemType = z.infer<typeof itemTypeSchema>;
export type UserRating = z.infer<typeof userRatingSchema>;
export type FunnelStatus = z.infer<typeof funnelStatusSchema>;

const nonBlank = z.string().trim().min(1);
const nodeCode = z.string().regex(/^L[1-4]-[0-9]{2}$/, "使用 L1-01 格式");

export const curriculumNodeSchema = z.strictObject({
  id: nodeCode,
  stage: learningStageSchema,
  title: nonBlank,
  deliverable: nonBlank,
  prerequisite_ids: z.array(nodeCode),
  search_hints: z.array(nonBlank).min(1),
  status: nodeStatusSchema,
});

export const curriculumSchema = z.strictObject({
  nodes: z.array(curriculumNodeSchema).min(8).max(14),
}).superRefine(({ nodes }, context) => {
  const indexById = new Map(nodes.map((node, index) => [node.id, index]));
  const stages = new Set(nodes.map((node) => node.stage));

  for (const stage of learningStageSchema.options) {
    if (!stages.has(stage)) {
      context.addIssue({ code: "custom", path: ["nodes"], message: `缺少 ${stage} 阶段` });
    }
  }

  for (const [index, node] of nodes.entries()) {
    if (indexById.get(node.id) !== index) {
      context.addIssue({ code: "custom", path: ["nodes", index, "id"], message: "节点 ID 重复" });
    }
    if (!node.id.startsWith(`${node.stage}-`)) {
      context.addIssue({ code: "custom", path: ["nodes", index, "id"], message: "节点 ID 必须匹配 stage" });
    }
    const seen = new Set<string>();
    for (const [position, dependency] of node.prerequisite_ids.entries()) {
      const path = ["nodes", index, "prerequisite_ids", position];
      const dependencyIndex = indexById.get(dependency);
      if (dependencyIndex === undefined) {
        context.addIssue({ code: "custom", path, message: "前置节点不存在" });
      } else if (nodes[dependencyIndex].stage > node.stage) {
        context.addIssue({ code: "custom", path, message: "前置节点不能位于更高阶段" });
      }
      if (seen.has(dependency)) {
        context.addIssue({ code: "custom", path, message: "前置节点重复" });
      }
      seen.add(dependency);
    }
  }

  const visiting = new Set<string>();
  const visited = new Set<string>();
  function visit(id: string): boolean {
    if (visiting.has(id)) return false;
    const index = indexById.get(id);
    if (visited.has(id) || index === undefined) return true;

    visiting.add(id);
    const acyclic = nodes[index].prerequisite_ids.every(visit);
    visiting.delete(id);
    if (acyclic) visited.add(id);
    return acyclic;
  }

  const cycleIndex = nodes.findIndex(({ id }) => !visit(id));
  if (cycleIndex !== -1) {
    context.addIssue({
      code: "custom",
      path: ["nodes", cycleIndex, "prerequisite_ids"],
      message: "前置关系必须构成有向无环图",
    });
  }
});

export const plannedQuerySchema = z.strictObject({
  intent_type: itemTypeSchema,
  query_text: nonBlank,
});

export const queryPlanSchema = z.strictObject({
  queries: z.array(plannedQuerySchema).min(4).max(6),
}).superRefine(({ queries }, context) => {
  const intents = new Set(queries.map(({ intent_type }) => intent_type));
  const usedQueries = new Set<string>();
  for (const intent of itemTypeSchema.options) {
    if (!intents.has(intent)) {
      context.addIssue({ code: "custom", path: ["queries"], message: `缺少 ${intent} 查询意图` });
    }
  }
  for (const [index, { query_text }] of queries.entries()) {
    const normalized = query_text.replace(/\s+/gu, " ").toLowerCase();
    if (usedQueries.has(normalized)) {
      context.addIssue({ code: "custom", path: ["queries", index, "query_text"], message: "查询词重复" });
    }
    usedQueries.add(normalized);
  }
});

export const scoreDimensionsSchema = z.strictObject({
  specificity: z.number().min(0).max(10),
  novelty: z.number().min(0).max(10),
  timeliness: z.number().min(0).max(10),
  anti_ad: z.number().min(0).max(10),
});

export const scoresSchema = scoreDimensionsSchema.extend({ total: z.number().min(0).max(10) });

export const l3TotalThreshold = 7;
export const l3NoveltyThreshold = 6;

export const judgeResultSchema = z.strictObject({
  item_type: itemTypeSchema,
  scores: scoreDimensionsSchema,
  knowledge_delta: nonBlank,
  limitation: nonBlank.max(80).nullable(),
  reject_reason: nonBlank.nullable(),
});

export type Curriculum = z.infer<typeof curriculumSchema>;
export type PlannedQuery = z.infer<typeof plannedQuerySchema>;
export type QueryPlan = z.infer<typeof queryPlanSchema>;
export type ScoreDimensions = z.infer<typeof scoreDimensionsSchema>;
export type Scores = z.infer<typeof scoresSchema>;
export type JudgeResult = z.infer<typeof judgeResultSchema>;

export interface RawCandidate {
  url: string;
  title: string;
  snippet: string;
  source_adapter: string;
  published_at?: string;
  raw_content?: string;
  metadata?: { stars?: number; updated_at?: string };
}
