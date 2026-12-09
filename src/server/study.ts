import type { Hono } from "hono";
import { z } from "zod";
import type { KnowledgeItem, Repository, StudyCitation, StudyMessage, StudyScope } from "../db/index.js";
import { createModelGateway, type ModelGateway } from "../models/index.js";
import { companionPrompt, synthesisPrompt } from "../prompts/study.js";
import { truncateForModel } from "../search/index.js";
import { Telemetry } from "../telemetry.js";
import { ApiError, idSchema, parseBody, requireItem, requireTopic, type ServerDependencies } from "./http.js";

const questionSchema = z.string().trim().min(1).max(3_000);
export const companionRequestSchema = z.strictObject({
  question: questionSchema,
  quote: z.string().min(1).max(1_500).refine((quote) => quote.trim().length > 0, "聚焦引语不能为空").optional(),
});
export const synthesisRequestSchema = z.strictObject({
  question: questionSchema,
  itemIds: z.array(idSchema).min(2).max(6).refine((ids) => new Set(ids).size === ids.length, "所选来源不能重复"),
});
const answerSchema = z.strictObject({ answer: z.string().trim().min(1).max(7_000) });

type CompanionRequest = z.infer<typeof companionRequestSchema>;
type SynthesisRequest = z.infer<typeof synthesisRequestSchema>;
type StudyDependencies = { repo: Repository; models: ModelGateway };

function citationFor(item: KnowledgeItem, index: number): StudyCitation {
  return { index, itemId: item.id, title: item.title };
}

function answerCitations(answer: string, sources: readonly StudyCitation[], requireAll: boolean): StudyCitation[] {
  const citations = new Map(sources.map((source) => [String(source.index), source]));
  const selected = new Map<number, StudyCitation>();
  // Check every numeric bracket so malformed citations cannot hide alongside valid ones.
  for (const match of answer.matchAll(/\[(?=\s*\d)/gu)) {
    const suffix = answer.slice(match.index);
    const valid = /^\[([1-9]\d*)\](?!\()/u.exec(suffix);
    const reference = valid ? citations.get(valid[1]) : undefined;
    if (!reference) throw new Error("资料引用必须使用已选来源的 [数字] 编号，多个编号请分别添加");
    selected.set(reference.index, reference);
  }
  if (requireAll && selected.size !== sources.length) {
    throw new Error("请在回答中逐一引用所有已选来源，例如 [1][2]，并说明各自与问题的关系");
  }
  return sources.filter(({ index }) => selected.has(index));
}

function historyContext(messages: readonly StudyMessage[]) {
  return messages.slice(-12).map(({ role, content }) => ({ role, content: content.slice(0, 1500) }));
}

function evidenceContext(item: KnowledgeItem) {
  return item.evidence_quotes.slice(0, 16).map((quote) => quote.slice(0, 1_200));
}

function contextAroundQuote(markdown: string, quote: string) {
  const offset = markdown.indexOf(quote);
  if (offset < 0) throw new ApiError(422, "聚焦引语无法在该文正文中找到", "QUOTE_NOT_IN_SOURCE");
  return markdown.slice(Math.max(0, offset - 550), offset + quote.length + 550);
}

async function ask(
  { repo, models }: StudyDependencies,
  scope: StudyScope,
  question: string,
  system: string,
  input: unknown,
  sources: readonly StudyCitation[],
) {
  const synthesis = scope.scope_type === "SYNTHESIS";
  const result = await models.completeJson({
    role: "extractor",
    stage: synthesis ? "study.synthesis" : "study.companion",
    system,
    input,
    maxTokens: 2_000,
    parse(value) {
      const { answer } = answerSchema.parse(value);
      return { answer, citations: answerCitations(answer, sources, synthesis) };
    },
  }).catch((error: unknown) => {
    throw new ApiError(502, error instanceof Error ? error.message : "研读模型调用失败", "STUDY_MODEL_FAILED");
  });
  const messages = repo.appendStudyExchange(scope, question, result.answer, result.citations);
  return { ...result, messages };
}

export async function askCompanion(deps: StudyDependencies, itemId: string, input: CompanionRequest) {
  const item = requireItem(deps.repo, itemId);
  const attempt = deps.repo.getRawAttempt(item.raw_attempt_id);
  const markdown = attempt?.raw_markdown?.trim() ? attempt.raw_markdown : deps.repo.getRawDocument(item.raw_doc_id)?.raw_markdown;
  if (!markdown?.trim()) throw new ApiError(422, "这篇文章没有可研读的完整正文", "SOURCE_BODY_MISSING");
  const scope = { scope_type: "COMPANION", topicId: item.topic_id, itemId: item.id } as const;
  return ask(deps, scope, input.question, companionPrompt, {
    question: input.question,
    focus: input.quote === undefined ? null : { quote: input.quote, context: contextAroundQuote(markdown, input.quote) },
    source: { index: 1, title: item.title, markdown: truncateForModel(markdown), evidence_quotes: evidenceContext(item) },
    history: historyContext(deps.repo.listStudyMessages(scope)),
  }, [citationFor(item, 1)]);
}

export async function askSynthesis(deps: StudyDependencies, topicId: string, input: SynthesisRequest) {
  const topic = requireTopic(deps.repo, topicId);
  const items = input.itemIds.map((id) => {
    const item = requireItem(deps.repo, id);
    if (item.topic_id !== topic.id) throw new ApiError(404, "所选文章不属于当前主题", "ITEM_NOT_IN_TOPIC");
    return item;
  });
  const sources = items.map((item, index) => citationFor(item, index + 1));
  const scope = { scope_type: "SYNTHESIS", topicId: topic.id, sourceItemIds: input.itemIds } as const;
  const prior = deps.repo.listStudyMessages({ scope_type: "SYNTHESIS", topicId: topic.id }).filter(({ source_item_ids }) =>
    source_item_ids.length === input.itemIds.length && source_item_ids.every((id, index) => id === input.itemIds[index]));
  return ask(deps, scope, input.question, synthesisPrompt, {
    question: input.question,
    sources: items.map((item, index) => ({
      ...sources[index],
      payload: item.payload,
      evidence_quotes: evidenceContext(item),
      claims: deps.repo.listItemClaims(item.id).map(({ claim_text, confirmed_by_user }) => ({ claim_text, confirmed_by_user })),
    })),
    history: historyContext(prior),
  }, sources);
}

export function registerStudyRoutes(app: Hono, deps: ServerDependencies): void {
  function newGateway(telemetry: Telemetry) {
    const { model, apiKey } = deps.config.models.extractor;
    if (!model || !apiKey) throw new ApiError(503, "研读需要配置抽取模型与对应 API Key", "MODEL_NOT_CONFIGURED");
    return createModelGateway(deps.config, telemetry, { fetch: deps.fetch });
  }

  app.get("/api/items/:itemId/companion/history", (c) => {
    const item = requireItem(deps.repo, c.req.param("itemId"));
    return c.json({ messages: deps.repo.listStudyMessages({ scope_type: "COMPANION", topicId: item.topic_id, itemId: item.id }) });
  });
  app.post("/api/items/:itemId/companion/chat", async (c) => {
    const input = await parseBody(c, companionRequestSchema);
    const telemetry = new Telemetry();
    const result = await askCompanion({ repo: deps.repo, models: newGateway(telemetry) }, c.req.param("itemId"), input);
    return c.json({ ...result, usage: telemetry.totals(0, 0) });
  });
  app.get("/api/topics/:topicId/synthesis/history", (c) => {
    const topic = requireTopic(deps.repo, c.req.param("topicId"));
    return c.json({ messages: deps.repo.listStudyMessages({ scope_type: "SYNTHESIS", topicId: topic.id }) });
  });
  app.post("/api/topics/:topicId/synthesis/chat", async (c) => {
    const input = await parseBody(c, synthesisRequestSchema);
    const telemetry = new Telemetry();
    const result = await askSynthesis({ repo: deps.repo, models: newGateway(telemetry) }, c.req.param("topicId"), input);
    return c.json({ ...result, usage: telemetry.totals(0, 0) });
  });
}
