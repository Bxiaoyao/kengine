import { createHash } from "node:crypto";
import type { CurriculumNode, SearchFrontier, Topic } from "../db/index.js";
import type { ModelGateway } from "../models/index.js";
import { alignmentFocus } from "./alignment.js";
import { queryPlanPrompt } from "../prompts/query-plan.js";
import { queryPlanSchema, type DomainType, type ItemType, type QueryPlan } from "../schemas/index.js";

export interface QueryPlanningInput {
  topic: Topic;
  node: CurriculumNode;
  frontiers: SearchFrontier[];
  incremental: boolean;
}

export interface SearchQuery {
  intent_type: ItemType;
  query_text: string;
  after?: string;
}

const practicalTerms: Record<DomainType, Record<ItemType, string>> = {
  OPEN_TECH: {
    TUTORIAL: "implementation guide",
    BLOG: "benchmark tradeoffs",
    CASE_STUDY: "reference implementation",
  },
  HIGH_NOISE_OPS: {
    TUTORIAL: "操作步骤 验证",
    BLOG: "数据 复盘",
    CASE_STUDY: "项目实战 对照",
  },
  CREATIVE_WORKFLOW: {
    TUTORIAL: "操作步骤 验收",
    BLOG: "实测 对比",
    CASE_STUDY: "制作案例 参数",
  },
};

function normalized(text: string): string {
  return text.normalize("NFKC").toLowerCase().replace(/\s+/gu, " ").trim();
}

function withoutDateOperators(text: string): string {
  return text.replace(/(?:^|\s)(?:after|before):\S+/giu, " ").replace(/\s+/gu, " ").trim();
}

function normalizedAngle(text: string): string {
  return normalized(withoutDateOperators(text).replace(/(?:^|\s)-\S+/gu, " "));
}

export function hashQuery(queryText: string, after?: string): string {
  return createHash("sha256").update(JSON.stringify([normalized(queryText), after ?? null])).digest("hex");
}

function queryText(query: SearchQuery, topic: Topic, node: CurriculumNode): string {
  const withoutDates = withoutDateOperators(query.query_text);
  const queryIsAdvanced = node.stage === "L3" || node.stage === "L4";
  const exclusions = queryIsAdvanced ? ["-培训", "-训练营", "-零基础", "-加微"] : ["-培训", "-训练营", "-加微"];
  const advancedTerms = /(?:复盘|压测|数据|避坑|对照|对比|案例|实战|操作|参数|实测|benchmarks?|latency|tradeoffs?|implementations?|failures?|case stud(?:y|ies)|steps?|reproducib\w*)/iu;
  const alternative = practicalTerms[topic.domain_type][query.intent_type];
  const practical = advancedTerms.test(normalizedAngle(withoutDates)) ? withoutDates : `${withoutDates} ${alternative}`;
  const focus = alignmentFocus(topic, node);
  const anchored = focus.mechanismTerms.some((term) => normalized(practical).includes(normalized(term)))
    ? practical
    : `${practical} ${node.search_hints[0] ?? focus.mechanismTerms[0] ?? ""}`.trim();
  const terms = new Set(anchored.split(/\s+/u));
  return [anchored, ...exclusions.filter((term) => !terms.has(term))].join(" ");
}

function lastExecutionDate(frontiers: readonly SearchFrontier[]): string | undefined {
  const latest = frontiers.reduce((max, frontier) => {
    const parsed = Date.parse(frontier.executed_at);
    return Number.isNaN(parsed) ? max : Math.max(max, parsed);
  }, -Infinity);
  return Number.isFinite(latest) ? new Date(latest).toISOString().slice(0, 10) : undefined;
}

export async function planQueries(input: QueryPlanningInput, models: ModelGateway): Promise<SearchQuery[]> {
  const { topic, node } = input;
  const frontiers = input.frontiers.filter(({ failure_reason }) => !failure_reason);
  const productiveFrontiers = frontiers.filter(({ results_passed }) => results_passed > 0);
  const yearAgo = new Date();
  yearAgo.setUTCFullYear(yearAgo.getUTCFullYear() - 1);
  const baseline = yearAgo.toISOString().slice(0, 10);
  const latest = lastExecutionDate(productiveFrontiers);
  const cutoff = latest && latest > baseline ? latest : undefined;
  const incremental = input.incremental && cutoff !== undefined;
  const history = frontiers.slice(0, 24).map(({ query_text, intent_type, results_fetched, results_passed, executed_at }) => ({
    query_text, intent_type, results_fetched, results_passed, executed_at,
  }));
  const genericAngles = new Set([normalizedAngle(topic.name), normalizedAngle(node.title), ""]);
  const groundedPlanSchema = queryPlanSchema.superRefine(({ queries }, context) => {
    const used = new Set<string>();
    for (const [index, query] of queries.entries()) {
      const angle = normalizedAngle(query.query_text);
      const effective = normalizedAngle(queryText(query, topic, node));
      if (genericAngles.has(angle) || used.has(angle) || used.has(effective)) {
        context.addIssue({ code: "custom", path: ["queries", index, "query_text"], message: "查询必须聚焦不同的可执行子角度" });
      }
      used.add(angle);
      used.add(effective);
    }
  });
  const plan = await models.completeJson<QueryPlan>({
    role: "planner",
    stage: "stage1.query_plan",
    system: queryPlanPrompt,
    schema: groundedPlanSchema,
    input: {
      topic_name: topic.name,
      domain_type: topic.domain_type,
      user_background: topic.user_background,
      node: {
        stage: node.stage, title: node.title, deliverable: node.deliverable, search_hints: node.search_hints,
      },
      incremental,
      search_history: history,
    },
    maxTokens: 1600,
  });

  const oldAngles = new Set(productiveFrontiers.map(({ query_text }) => normalizedAngle(query_text)));
  const previousHashes = new Set(productiveFrontiers.map(({ query_hash }) => query_hash));
  return plan.queries.map((query) => {
    const text = queryText(query, topic, node);
    const alreadySearched = oldAngles.has(normalizedAngle(query.query_text)) || oldAngles.has(normalizedAngle(text))
      || previousHashes.has(hashQuery(text, baseline)) || previousHashes.has(hashQuery(text));
    const after = cutoff && (incremental || alreadySearched) ? cutoff : baseline;
    return { intent_type: query.intent_type, query_text: text, after };
  });
}
