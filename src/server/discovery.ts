import type { Hono } from "hono";
import { z } from "zod";
import { RepositoryConflictError, RepositoryInputError } from "../db/errors.js";
import { shanghaiDay } from "../pipeline/explore/day.js";
import { describeExplore, runExplore } from "../pipeline/explore/external.js";
import { answerLocalQuestion } from "../pipeline/explore/questions.js";
import { deferPracticeAt, loadToday, resolveDiscovery, scheduleRecallAt, scheduleRetestAt } from "../pipeline/explore/today.js";
import { discoveryEventTypeSchema, practiceVerdictSchema } from "../schemas/discovery.js";
import { ApiError, idSchema, parseBody, parseId, requireItem, type ServerDependencies } from "./http.js";

const eventInput = z.strictObject({
  idempotencyKey: z.string().trim().min(8).max(120),
  version: z.number().int().positive(),
  type: discoveryEventTypeSchema,
  payload: z.record(z.string(), z.unknown()).optional(),
  undoEventId: idSchema.optional(),
});
const attemptInput = z.strictObject({
  idempotencyKey: z.string().trim().min(8).max(120),
  discoveryId: idSchema,
  version: z.number().int().positive(),
  kind: z.enum(["FIRST", "RETEST", "RECALL"]),
  firstAnswer: z.string().trim().max(4_000).optional(),
  hintUsed: z.boolean().optional(),
  revisedAnswer: z.string().trim().max(4_000).optional(),
  verdict: practiceVerdictSchema.optional(),
  revealOnly: z.boolean().optional(),
  scheduleRetest: z.boolean().optional(),
});
const readInput = z.strictObject({
  read: z.literal(true),
});
const questionInput = z.strictObject({
  question: z.string().trim().min(1).max(3_000),
  topicIds: z.array(idSchema).max(12).optional(),
  save: z.boolean().optional(),
});
const followupInput = z.strictObject({
  discoveryId: idSchema,
  version: z.number().int().positive(),
  kind: z.enum(["RECALL", "RETEST"]),
  action: z.enum(["defer", "cancel"]),
});
const exploreInput = z.strictObject({
  acceptUnknown: z.boolean().optional(),
});
const progressInput = z.strictObject({
  heading: z.string().trim().max(300).nullable().optional(),
  scrollRatio: z.number().min(0).max(1).nullable().optional(),
  draft: z.string().max(12_000).nullable().optional(),
}).refine((input) => Object.values(input).some((value) => value !== undefined), "需要提供阅读断点或草稿");

function nowOf(deps: ServerDependencies): Date {
  return deps.now?.() ?? new Date();
}

export function registerDiscoveryRoutes(app: Hono, deps: ServerDependencies): void {
  const { repo } = deps;

  app.get("/api/discoveries/today", (c) => {
    const now = nowOf(deps);
    return c.json({ ...loadToday(repo, now), explore: describeExplore(repo, deps.config, now, deps.explore) });
  });
  app.get("/api/discoveries/explore", (c) => c.json(describeExplore(repo, deps.config, nowOf(deps), deps.explore)));
  app.post("/api/discoveries/explore", async (c) => {
    const input = await parseBody(c, exploreInput);
    const now = nowOf(deps);
    const result = await runExplore(repo, deps.config, now, { acceptUnknown: input.acceptUnknown, tools: deps.explore });
    return c.json({ ...result, today: { ...loadToday(repo, now), explore: describeExplore(repo, deps.config, now, deps.explore) } });
  });

  app.post("/api/discoveries/:discoveryId/events", async (c) => {
    const discoveryId = parseId(c.req.param("discoveryId"));
    const input = await parseBody(c, eventInput);
    loadToday(repo, nowOf(deps));
    const discovery = resolveDiscovery(repo.discoveries, discoveryId, input.version);
    if (!discovery) throw new ApiError(404, "找不到这道发现题", "DISCOVERY_NOT_FOUND");
    const day = shanghaiDay(nowOf(deps));
    try {
      if (input.type === "undo") {
        const target = input.undoEventId
          ? repo.discoveries.listEvents(discoveryId).find((event) => event.id === input.undoEventId)
          : repo.discoveries.lastActiveFeedback(discoveryId);
        if (!target || target.discovery_id !== discoveryId) {
          throw new ApiError(404, "找不到可撤销的反馈", "FEEDBACK_NOT_FOUND");
        }
        const event = repo.discoveries.addEvent({
          idempotency_key: input.idempotencyKey,
          batch_day: day,
          discovery_id: discovery.id,
          discovery_version: discovery.version,
          event_type: "undo",
          payload: input.payload,
          undone_event_id: target.id,
        });
        return c.json({ event, today: loadToday(repo, nowOf(deps)) });
      }
      if (input.type === "hint") {
        repo.discoveries.markHintUsed(discovery.id, discovery.version, "FIRST");
      }
      const event = repo.discoveries.addEvent({
        idempotency_key: input.idempotencyKey,
        batch_day: day,
        discovery_id: discovery.id,
        discovery_version: discovery.version,
        event_type: input.type,
        payload: input.payload,
      });
      if (input.type === "try") {
        const first = repo.discoveries.getAttempt(discovery.id, discovery.version, "FIRST");
        const now = nowOf(deps);
        if (first) repo.discoveries.scheduleRetest(discovery.id, discovery.version, scheduleRetestAt(now), scheduleRecallAt(now));
      }
      return c.json({ event, today: loadToday(repo, nowOf(deps)) }, 201);
    } catch (error) {
      if (error instanceof RepositoryConflictError) throw new ApiError(409, error.message, "CONFLICT");
      throw error;
    }
  });

  app.post("/api/practice/attempts", async (c) => {
    const input = await parseBody(c, attemptInput);
    loadToday(repo, nowOf(deps));
    const discovery = resolveDiscovery(repo.discoveries, input.discoveryId, input.version);
    if (!discovery) throw new ApiError(404, "找不到这道发现题", "DISCOVERY_NOT_FOUND");
    const answer = input.firstAnswer?.trim() ?? "";
    if (!input.revealOnly && !answer) throw new ApiError(400, "请先写下第一次答案，或明确选择直接看解释", "INVALID_INPUT");
    if (input.kind === "RECALL") {
      const first = repo.discoveries.getAttempt(discovery.id, discovery.version, "FIRST");
      if (!first?.recall_due_at || first.recall_verdict === "cancelled") {
        throw new ApiError(409, "这道题还没有安排次日回忆", "RECALL_NOT_SCHEDULED");
      }
      if (first.recall_due_at > nowOf(deps).toISOString()) {
        throw new ApiError(409, "次日回忆尚未到期，提前练习不会改期", "RECALL_NOT_DUE");
      }
      try {
        const attempt = repo.discoveries.saveRecall(discovery.id, discovery.version, answer);
        return c.json({ attempt, today: loadToday(repo, nowOf(deps)) }, 201);
      } catch (error) {
        if (error instanceof RepositoryConflictError) throw new ApiError(409, error.message, "CONFLICT");
        if (error instanceof RepositoryInputError) throw new ApiError(400, error.message, "INVALID_INPUT");
        throw error;
      }
    }
    const kind = input.kind;
    if (kind === "RETEST") {
      const first = repo.discoveries.getAttempt(discovery.id, discovery.version, "FIRST");
      if (!first?.due_at) throw new ApiError(409, "这道题还没有安排换题复测", "RETEST_NOT_SCHEDULED");
      if (first.due_at > nowOf(deps).toISOString()) {
        throw new ApiError(409, "换题复测尚未到期，提前练习不会改期", "RETEST_NOT_DUE");
      }
    }
    try {
      const attempt = repo.transaction(() => {
        const saved = repo.discoveries.addAttempt({
          idempotency_key: input.idempotencyKey,
          discovery_id: discovery.id,
          discovery_version: discovery.version,
          kind,
          prompt: kind === "RETEST" ? discovery.retest.prompt : discovery.prompt,
          first_answer: answer,
          hint_used: input.hintUsed,
          revised_answer: input.revisedAnswer,
          verdict: input.verdict ?? (input.revealOnly ? "unanswered" : null),
        });
        if (kind === "FIRST") {
          repo.discoveries.addEvent({
            idempotency_key: `${input.idempotencyKey}:opened`,
            batch_day: shanghaiDay(nowOf(deps)),
            discovery_id: discovery.id,
            discovery_version: discovery.version,
            event_type: "opened",
            payload: { reveal: true },
          });
        }
        if (input.scheduleRetest && kind === "FIRST") {
          const now = nowOf(deps);
          return repo.discoveries.scheduleRetest(discovery.id, discovery.version, scheduleRetestAt(now), scheduleRecallAt(now));
        }
        return saved;
      });
      return c.json({ attempt, today: loadToday(repo, nowOf(deps)) }, 201);
    } catch (error) {
      if (error instanceof RepositoryConflictError) throw new ApiError(409, error.message, "CONFLICT");
      if (error instanceof RepositoryInputError) throw new ApiError(400, error.message, "INVALID_INPUT");
      throw error;
    }
  });

  app.patch("/api/items/:itemId/read", async (c) => {
    await parseBody(c, readInput);
    const item = requireItem(repo, c.req.param("itemId"));
    const updated = repo.markItemRead(item.id);
    if (!updated) throw new ApiError(404, "找不到文章", "ITEM_NOT_FOUND");
    const { embedding: _embedding, ...publicItem } = updated;
    return c.json({ item: publicItem });
  });

  app.post("/api/practice/followups", async (c) => {
    const input = await parseBody(c, followupInput);
    const discovery = resolveDiscovery(repo.discoveries, input.discoveryId, input.version);
    if (!discovery) throw new ApiError(404, "找不到这道发现题", "DISCOVERY_NOT_FOUND");
    const first = repo.discoveries.getAttempt(discovery.id, discovery.version, "FIRST");
    if (!first) throw new ApiError(409, "请先完成首次作答", "ATTEMPT_NOT_FOUND");
    try {
      const current = input.kind === "RECALL" ? first.recall_due_at : first.due_at;
      const attempt = input.action === "cancel"
        ? repo.discoveries.cancelFollowup(discovery.id, discovery.version, input.kind)
        : repo.discoveries.deferFollowup(
          discovery.id, discovery.version, input.kind, deferPracticeAt(current ?? nowOf(deps).toISOString(), nowOf(deps)),
        );
      return c.json({ attempt, today: loadToday(repo, nowOf(deps)) });
    } catch (error) {
      if (error instanceof RepositoryConflictError) throw new ApiError(409, error.message, "CONFLICT");
      if (error instanceof RepositoryInputError) throw new ApiError(400, error.message, "INVALID_INPUT");
      throw error;
    }
  });

  app.post("/api/questions", async (c) => {
    const input = await parseBody(c, questionInput);
    if (input.topicIds?.some((topicId) => !repo.getTopic(topicId) || repo.getTopic(topicId)?.archived_at)) {
      throw new ApiError(404, "所选主题不存在或已归档", "TOPIC_NOT_FOUND");
    }
    const answer = answerLocalQuestion(repo, input.question, input.topicIds);
    if (input.save !== true || answer.hits.length) return c.json({ id: "", ...answer });
    const existing = repo.discoveries.listQuestions().find((item) => item.question === input.question && item.status !== "answered");
    const saved = existing ?? repo.discoveries.saveQuestion({
      question: input.question,
      topic_id: input.topicIds?.[0] ?? null,
      status: "saved",
      answer,
    });
    return c.json({ id: saved.id, ...answer }, 201);
  });
  app.get("/api/questions", (c) => c.json({ questions: repo.discoveries.listQuestions() }));
  app.patch("/api/questions/:questionId", async (c) => {
    const input = await parseBody(c, z.object({ status: z.literal("answered") }));
    const question = repo.discoveries.resolveQuestion(c.req.param("questionId"));
    if (!question) throw new ApiError(404, "找不到这个问题", "QUESTION_NOT_FOUND");
    for (const item of repo.discoveries.listQuestions()) {
      if (item.question === question.question && item.status !== "answered") repo.discoveries.resolveQuestion(item.id);
    }
    return c.json({ question: { ...question, status: input.status } });
  });

  app.get("/api/items/:itemId/progress", (c) => {
    const item = requireItem(repo, c.req.param("itemId"));
    return c.json({ progress: repo.discoveries.getReadingProgress(item.id) ?? null });
  });
  app.patch("/api/items/:itemId/progress", async (c) => {
    const item = requireItem(repo, c.req.param("itemId"));
    const input = await parseBody(c, progressInput);
    return c.json({
      progress: repo.discoveries.saveReadingProgress(item.id, {
        heading: input.heading, scroll_ratio: input.scrollRatio, draft: input.draft,
      }),
    });
  });
}
