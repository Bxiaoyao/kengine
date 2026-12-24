import type { Hono } from "hono";
import { z } from "zod";
import { RepositoryConflictError, RepositoryInputError } from "../db/errors.js";
import {
  applyAttach, exportReviewMarkdown, loadReview, loadTrack, previewAttach, skipTask, startTrack, stopTrack, submitTask, verifyTask,
} from "../pipeline/explore/tracks.js";
import { ApiError, idSchema, parseBody, parseId, type ServerDependencies } from "./http.js";

const startInput = z.strictObject({
  discoveryId: idSchema,
  version: z.number().int().positive(),
});
const answerInput = z.strictObject({
  firstAnswer: z.string().trim().min(1).max(4_000),
  hintUsed: z.boolean().optional(),
});
const verifyInput = z.strictObject({
  verdict: z.enum(["independent", "hinted", "missed"]),
});
const stopInput = z.strictObject({
  explanation: z.string().trim().max(4_000).optional(),
});
const previewInput = z.strictObject({
  topicId: idSchema,
  nodeId: idSchema,
});
const applyInput = z.strictObject({
  previewId: idSchema,
});

function nowOf(deps: ServerDependencies): Date {
  return deps.now?.() ?? new Date();
}

function wrap(error: unknown): never {
  if (error instanceof RepositoryConflictError) throw new ApiError(409, error.message, "CONFLICT");
  if (error instanceof RepositoryInputError) throw new ApiError(400, error.message, "INVALID_INPUT");
  throw error;
}

function positionOf(value: string): number {
  const position = Number(value);
  if (!Number.isInteger(position) || position < 1 || position > 3) {
    throw new ApiError(400, "短任务序号无效", "INVALID_INPUT");
  }
  return position;
}

export function registerTrackRoutes(app: Hono, deps: ServerDependencies): void {
  const { repo } = deps;

  app.get("/api/tracks", (c) => {
    const discoveryId = parseId(c.req.query("discoveryId"));
    const version = Number(c.req.query("version") ?? "1");
    if (!Number.isInteger(version) || version < 1) throw new ApiError(400, "发现版本无效", "INVALID_INPUT");
    return c.json({ track: loadTrack(repo, discoveryId, version) });
  });

  app.post("/api/tracks", async (c) => {
    const input = await parseBody(c, startInput);
    try {
      return c.json(startTrack(repo, input.discoveryId, input.version), 201);
    } catch (error) { wrap(error); }
  });

  app.get("/api/tracks/:trackId", (c) => {
    const track = repo.tracks.getTrack(parseId(c.req.param("trackId")));
    if (!track) throw new ApiError(404, "找不到这项深入练习", "TRACK_NOT_FOUND");
    const view = loadTrack(repo, track.discovery_id, track.discovery_version);
    if (!view) throw new ApiError(404, "找不到这项深入练习", "TRACK_NOT_FOUND");
    return c.json(view);
  });

  app.post("/api/tracks/:trackId/tasks/:position", async (c) => {
    const input = await parseBody(c, answerInput);
    try {
      return c.json(submitTask(repo, parseId(c.req.param("trackId")), positionOf(c.req.param("position")), input.firstAnswer, input.hintUsed));
    } catch (error) { wrap(error); }
  });

  app.post("/api/tracks/:trackId/tasks/:position/verify", async (c) => {
    const input = await parseBody(c, verifyInput);
    try {
      return c.json(verifyTask(repo, parseId(c.req.param("trackId")), positionOf(c.req.param("position")), input.verdict));
    } catch (error) { wrap(error); }
  });

  app.post("/api/tracks/:trackId/tasks/:position/skip", async (c) => {
    try {
      return c.json(skipTask(repo, parseId(c.req.param("trackId")), positionOf(c.req.param("position"))));
    } catch (error) { wrap(error); }
  });

  app.post("/api/tracks/:trackId/stop", async (c) => {
    const input = await parseBody(c, stopInput);
    try {
      return c.json(stopTrack(repo, parseId(c.req.param("trackId")), input.explanation));
    } catch (error) { wrap(error); }
  });

  app.post("/api/tracks/:trackId/attach-preview", async (c) => {
    const input = await parseBody(c, previewInput);
    try {
      return c.json({ preview: previewAttach(repo, parseId(c.req.param("trackId")), input.topicId, input.nodeId) }, 201);
    } catch (error) { wrap(error); }
  });

  app.post("/api/tracks/:trackId/attach", async (c) => {
    const input = await parseBody(c, applyInput);
    try {
      return c.json(applyAttach(repo, parseId(c.req.param("trackId")), input.previewId));
    } catch (error) { wrap(error); }
  });

  app.get("/api/review", (c) => c.json(loadReview(repo, nowOf(deps))));
  app.get("/api/review/export", (c) => {
    const markdown = exportReviewMarkdown(loadReview(repo, nowOf(deps)));
    return c.body(markdown, 200, { "Content-Type": "text/markdown; charset=utf-8" });
  });
}
