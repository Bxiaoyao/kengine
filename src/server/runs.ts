import type { Context, Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import type { PipelineRun, Repository, Topic } from "../db/index.js";
import { errorMessage } from "../pipeline/collection.js";
import { createEngineContext } from "../pipeline/context.js";
import { usesStarterSources } from "../pipeline/discovery.js";
import { executeRun, runDiscovery, type EngineContext, type Target } from "../pipeline/engine.js";
import { assertCommandConfig } from "../pipeline/preflight.js";
import { rescueDocument } from "../pipeline/rescue.js";
import { createSearchAdapters, ManualClipAdapter } from "../search/index.js";
import { MAX_DOCUMENT_BYTES } from "../search/http.js";
import { Telemetry, type StageProgress } from "../telemetry.js";
import { ApiError, parseBody, parseId, requireTopic, type ServerDependencies } from "./http.js";
import { auditRun, listRunHistory } from "./run-audit.js";

const identifier = z.string().trim().min(1).max(256);
const radarRequest = z.strictObject({
  nodeId: identifier,
  limit: z.number().int().min(1).max(100).default(20),
  incremental: z.boolean().default(false),
  adapters: z.array(z.enum(["tavily", "bocha", "serper", "github"])).min(1).max(4).optional(),
  skipEmbedding: z.boolean().default(false),
});
const clipRequest = z.strictObject({
  nodeId: identifier,
  title: z.string().trim().min(1).max(500).optional(),
  url: z.string().trim().min(1).max(4_096).optional(),
  content: z.string().max(MAX_DOCUMENT_BYTES).optional(),
  publishedAt: z.string().optional(),
  skipEmbedding: z.boolean().default(false),
}).refine((value) => Boolean(value.url || value.content?.trim()), "请提供剪藏正文或链接");

const progressByStage: Record<string, number> = {
  stage1: 10,
  stage2_search: 22,
  stage2_fetch: 40,
  stage3_l0_l1: 55,
  stage3_l2_embedding: 65,
  stage3_l2_fold: 73,
  stage3_l3: 82,
  stage4: 93,
};

function nodeTarget(repo: Repository, topic: Topic, nodeId: string): Target {
  const node = repo.getNode(topic.id, nodeId);
  if (!node) throw new ApiError(404, "该主题下没有指定路线节点", "NODE_NOT_FOUND");
  return { topic, node };
}

function streamRun(
  c: Context, deps: ServerDependencies, skipEmbedding: boolean, kind: "radar" | "clip",
  operation: (engine: EngineContext) => Promise<PipelineRun>,
): Response {
  c.header("Cache-Control", "no-cache, no-transform");
  c.header("X-Accel-Buffering", "no");
  return streamSSE(c, async (stream) => {
    let progress = 0;
    let sequence = 0;
    let pending = Promise.resolve();
    const send = (event: string, payload: object): void => {
      if (stream.aborted) return;
      const message = { event, id: String(++sequence), data: JSON.stringify(payload) };
      pending = pending.then(async () => {
        if (!stream.aborted) await stream.writeSSE(message);
      }).catch(() => undefined);
    };
    const observe = (event: StageProgress): void => {
      const start = progressByStage[event.stage] ?? progress;
      progress = Math.max(progress, start + (event.state === "completed" ? 3 : 0));
      send("stage", { ...event, progress });
    };
    const telemetry = new Telemetry(observe);
    try {
      send("stage", { stage: "queued", state: "started", progress: 0, cost_cny: 0, duration_ms: 0 });
      const engine = createEngineContext(deps.repo, deps.config, { telemetry, skipEmbedding, fetch: deps.fetch, log: deps.log });
      const run = await operation(engine);
      const audit = auditRun(deps.repo, run, kind);
      const failure = audit.deadLetters.find(({ stage }) => stage === "stage1_discovery");
      if (failure) send("error", { message: failure.error, stage: failure.stage, ...audit });
      else send("result", { progress: 100, cost_cny: run.estimated_cost_cny, ...audit });
    } catch (error) {
      send("error", { message: errorMessage(error) });
    }
    await pending;
  });
}

function checkConfig(check: () => void): void {
  try { check(); }
  catch (error) { throw new ApiError(503, errorMessage(error), "MISSING_CONFIGURATION"); }
}

export function registerRunRoutes(app: Hono, deps: ServerDependencies): void {
  const { repo, config } = deps;
  app.get("/api/topics/:topicId/runs", (c) => {
    const topic = requireTopic(repo, parseId(c.req.param("topicId")));
    return c.json({ runs: listRunHistory(repo, topic.id) });
  });

  app.get("/api/runs/:runId/audit", (c) => {
    const run = repo.getRun(parseId(c.req.param("runId")));
    if (!run) throw new ApiError(404, "找不到运行记录", "RUN_NOT_FOUND");
    return c.json(auditRun(repo, run));
  });

  app.post("/api/topics/:topicId/radar/stream", async (c) => {
    const topic = requireTopic(repo, parseId(c.req.param("topicId")));
    const { nodeId, limit, incremental, adapters, skipEmbedding } = await parseBody(c, radarRequest);
    const target = nodeTarget(repo, topic, nodeId);
    checkConfig(() => assertCommandConfig(config, "run", { domainType: topic.domain_type, skipEmbedding }));
    return streamRun(c, deps, skipEmbedding, "radar", (engine) => {
      const sources = createSearchAdapters(config, engine.telemetry, engine.log, {
        domainType: topic.domain_type,
        allow: adapters,
        includeSecondaryWeb: usesStarterSources(topic, target.node, repo),
      });
      return runDiscovery(target, engine, sources, { limit, incremental });
    });
  });

  app.post("/api/topics/:topicId/clip/stream", async (c) => {
    const topic = requireTopic(repo, parseId(c.req.param("topicId")));
    const { nodeId, title, url, content, publishedAt, skipEmbedding } = await parseBody(c, clipRequest);
    const target = nodeTarget(repo, topic, nodeId);
    checkConfig(() => assertCommandConfig(config, "clip", { skipEmbedding }));
    const candidate = await new ManualClipAdapter().read({ title, url, text: content, publishedAt }).catch((error: unknown) => {
      throw new ApiError(400, errorMessage(error), "INVALID_CLIP");
    });
    return streamRun(c, deps, skipEmbedding, "clip", (engine) => executeRun(target, engine, async () => [{ candidate }]));
  });

  app.post("/api/audit/:rawDocId/rescue", async (c) => {
    const rawDocId = parseId(c.req.param("rawDocId"));
    const requestedAttempt = c.req.query("attemptId");
    const attemptId = requestedAttempt === undefined ? undefined : Number(requestedAttempt);
    if (attemptId !== undefined && (!/^\d+$/u.test(requestedAttempt ?? "") || !Number.isSafeInteger(attemptId) || attemptId < 1)) {
      throw new ApiError(400, "无效的审计记录编号", "INVALID_ID");
    }
    if (!repo.getRawDocument(rawDocId)) throw new ApiError(404, "找不到原始文档", "DOCUMENT_NOT_FOUND");
    if (attemptId !== undefined && repo.getRawAttempt(attemptId)?.raw_doc_id !== rawDocId) {
      throw new ApiError(404, "找不到指定的文档审计记录", "ATTEMPT_NOT_FOUND");
    }
    const existing = repo.getItemForRawDocument(rawDocId);
    if (existing) {
      const runId = repo.getRawAttempt(existing.raw_attempt_id)?.run_id;
      return c.json({ item: existing, run: runId ? repo.getRun(runId) ?? null : null, reused: true });
    }
    const attempt = repo.getRescuableAttempt(rawDocId, attemptId);
    if (!attempt) throw new ApiError(409, "没有可捞回且已抓取完整正文的记录", "NOT_RESCUABLE");
    const node = repo.getNodeById(attempt.node_id);
    if (!node || node.node_kind !== "CURRICULUM") throw new ApiError(409, "原路线节点已不可用", "NODE_UNAVAILABLE");
    const topic = requireTopic(repo, node.topic_id);
    checkConfig(() => {
      if (!config.models.extractor.model || !config.models.extractor.apiKey) throw new Error("捞回需要 LLM_MODEL_EXTRACTOR 和可用于该端点的 API Key");
    });
    const result = await rescueDocument(attempt, { topic, node }, createEngineContext(repo, config, { fetch: deps.fetch, log: deps.log }));
    if (!result.item) {
      const saved = repo.getItemForRawDocument(rawDocId);
      if (saved) return c.json({ item: saved, run: result.run, reused: true });
      const message = repo.listDeadLetters(result.run.id)[0]?.error ?? "捞回抽取失败";
      return c.json({ error: { code: "RESCUE_FAILED", message }, run: result.run }, 422);
    }
    return c.json({ ...result, reused: false }, 201);
  });
}
