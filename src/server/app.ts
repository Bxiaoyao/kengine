import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { RepositoryConflictError, RepositoryInputError, type KnowledgeItem } from "../db/index.js";
import { createModelGateway } from "../models/index.js";
import { CURRICULUM_PREVIEW_NOTICE, initializeCurriculum, previewCurriculum } from "../pipeline/curriculum.js";
import { applyFeedback } from "../pipeline/feedback.js";
import { assertCommandConfig } from "../pipeline/preflight.js";
import { createSearchAdapters } from "../search/index.js";
import { domainTypeSchema, learningStageSchema, nodeStatusSchema, type DomainType } from "../schemas/index.js";
import { Telemetry } from "../telemetry.js";
import { ApiError, apiErrorResponse, idSchema, parseBody, parseId, requireItem, requireTopic, type ServerDependencies } from "./http.js";
import { registerDiscoveryRoutes } from "./discovery.js";
import { registerTrackRoutes } from "./tracks.js";
import { registerRunRoutes } from "./runs.js";
import { registerStudyRoutes } from "./study.js";

const defaultWebRoot = fileURLToPath(new URL("../../web/dist/", import.meta.url));
const loopbackHosts = ["localhost", "127.0.0.1", "[::1]"];
const readMethods = new Set(["GET", "HEAD", "OPTIONS"]);
const publicationPolicy = [
  "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: https:", "font-src 'self'", "connect-src 'self'", "object-src 'none'",
  "base-uri 'none'", "frame-ancestors 'none'", "form-action 'self'",
].join("; ");

const title = z.string().trim().min(1).max(300);
const noteText = z.string().trim().max(12_000);
const coordinate = z.number().finite().min(-100_000).max(100_000);
const topicInput = z.strictObject({
  name: title,
  domainType: domainTypeSchema.optional(),
  background: z.string().trim().max(5_000).optional(),
  refresh: z.boolean().optional(),
});
const topicPatch = z.strictObject({
  name: title.optional(),
  background: z.string().trim().max(5_000).transform((value) => value || null).nullable().optional(),
  pinned: z.boolean().optional(),
  archived: z.boolean().optional(),
}).refine((input) => Object.values(input).some((value) => value !== undefined), "需要提供至少一个要更新的字段");
const emptyInput = z.strictObject({});
const nodePatch = z.strictObject({
  status: nodeStatusSchema.optional(),
  pos_x: coordinate.optional(),
  pos_y: coordinate.optional(),
  title: title.optional(),
  note_text: noteText.optional(),
}).refine((input) => Object.values(input).some((value) => value !== undefined), "需要提供至少一个要更新的字段");
const noteInput = z.strictObject({
  title,
  note_text: noteText.optional(),
  stage: learningStageSchema.optional(),
  pos_x: coordinate.optional(),
  pos_y: coordinate.optional(),
});
const learningNoteInput = z.strictObject({ text: noteText.min(1) });
const learningCompletionInput = z.strictObject({
  completed: z.boolean(),
  deliverable: z.string().trim().max(12_000).optional(),
}).refine(({ completed, deliverable }) => !completed || !!deliverable, {
  message: "完成节点前请写下交付物（成果说明或链接）",
  path: ["deliverable"],
});
const ratingInput = z.strictObject({
  rating: z.enum(["useful", "meh", "trash"]),
  banDomain: z.boolean().optional(),
});
const claimInput = z.strictObject({
  claims: z.array(z.strictObject({ id: idSchema.optional(), text: z.string().trim().min(1).max(2_000) })).min(1).max(30),
});
const highlightInput = z.strictObject({
  topicId: idSchema,
  itemId: idSchema,
  quoteText: z.string().trim().min(1).max(15_000),
  noteText: noteText.optional(),
});
const blacklistInput = z.strictObject({ domain: z.string().trim().min(1).max(253).refine((value) => !value.includes(","), "一次只能提交一个域名") });

function hostname(authority: string): string | undefined {
  if (!authority || /[\s/@\\?#,]/u.test(authority)) return undefined;
  try {
    return new URL(`http://${authority}`).hostname.toLowerCase().replace(/\.$/u, "");
  } catch {
    return undefined;
  }
}

function originHostname(origin: string): string | undefined {
  try {
    const parsed = new URL(origin);
    if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password) return undefined;
    return parsed.hostname.toLowerCase().replace(/\.$/u, "");
  } catch {
    return undefined;
  }
}

function apiPath(path: string): boolean {
  return /^\/api(?:\/|$)/iu.test(path);
}

function progress(nodes: readonly { status: string }[]) {
  const total = nodes.length;
  const mastered = nodes.filter((node) => node.status === "mastered").length;
  return { total, mastered, percent: total ? Math.round(mastered * 100 / total) : 0 };
}

function viewItem(item: KnowledgeItem) {
  const { embedding: _embedding, ...publicItem } = item;
  return publicItem;
}

const ratingOrder: Record<KnowledgeItem["user_rating"], number> = { useful: 3, unrated: 2, meh: 1, trash: 0 };

function recommendOrder(left: KnowledgeItem, right: KnowledgeItem): number {
  return ratingOrder[right.user_rating] - ratingOrder[left.user_rating]
    || right.scores.total - left.scores.total
    || right.created_at.localeCompare(left.created_at)
    || left.id.localeCompare(right.id);
}

function applyWebFeedback(deps: ServerDependencies, options: Parameters<typeof applyFeedback>[1]) {
  try {
    return applyFeedback({ repo: deps.repo, blacklistPath: deps.config.domainBlacklistPath }, options);
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("无效域名")) {
      throw new ApiError(400, error.message, "INVALID_DOMAIN");
    }
    throw error;
  }
}

function itemDomain(item: KnowledgeItem): string {
  try {
    const source = new URL(item.source_url);
    if (["http:", "https:"].includes(source.protocol) && source.hostname) return source.hostname;
  } catch { /* Local clips may lack a public source URL. */ }
  throw new ApiError(400, "这篇文章没有可加入黑名单的来源域名", "NO_SOURCE_DOMAIN");
}

export function createApp(deps: ServerDependencies): Hono {
  const { repo, config, log = console.error } = deps;
  const app = new Hono();
  const allowedHosts = new Set(loopbackHosts);
  if (deps.host && deps.host !== "0.0.0.0" && deps.host !== "::") {
    const configured = hostname(deps.host.includes(":") && !deps.host.startsWith("[") ? `[${deps.host}]` : deps.host);
    if (configured) allowedHosts.add(configured);
  }
  for (const extra of [...(deps.config.allowedHosts ?? []), ...(deps.allowedHosts ?? [])]) {
    const configured = hostname(extra);
    if (configured) allowedHosts.add(configured);
  }
  const buildingTopics = new Set<string>();
  const previewingTopics = new Set<string>();

  function curriculumDependencies(domainType: DomainType, needsNetwork: boolean) {
    if (needsNetwork) {
      try {
        assertCommandConfig(config, "init", { domainType });
      } catch (error) {
        if (error instanceof Error) throw new ApiError(503, error.message, "CONFIG_REQUIRED");
        throw error;
      }
    }
    const telemetry = new Telemetry();
    return {
      repo, telemetry, log,
      adapters: needsNetwork ? createSearchAdapters(config, telemetry, log, { domainType }) : [],
      models: createModelGateway(config, telemetry, { fetch: deps.fetch }),
    };
  }

  app.onError((error, c) => {
    if (error instanceof ApiError) return apiErrorResponse(c, error);
    if (error instanceof RepositoryConflictError) return apiErrorResponse(c, new ApiError(409, error.message, "CONFLICT"));
    if (error instanceof RepositoryInputError) return apiErrorResponse(c, new ApiError(400, error.message, "INVALID_INPUT"));
    log(`工作台请求失败 ${c.req.method} ${c.req.path} · ${error.message}`);
    return apiErrorResponse(c, new ApiError(500, "本地工作台处理请求失败", "INTERNAL_ERROR"));
  });
  app.notFound((c) => apiErrorResponse(c, new ApiError(404, "找不到请求的路由", "NOT_FOUND")));
  app.use("*", async (c, next) => {
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Referrer-Policy", "no-referrer");
    c.header("Content-Security-Policy", publicationPolicy);
    const url = new URL(c.req.url);
    const requestedHost = hostname(c.req.header("host") ?? url.host);
    if (!requestedHost || !allowedHosts.has(requestedHost)) {
      throw new ApiError(403, "该主机名无法访问本地工作台", "HOST_FORBIDDEN");
    }
    if (apiPath(c.req.path)) {
      c.header("Cache-Control", "no-store");
      const origin = c.req.header("origin");
      if (!readMethods.has(c.req.method) && origin !== undefined) {
        const originHost = originHostname(origin);
        if (!originHost || !allowedHosts.has(originHost)) {
          throw new ApiError(403, "仅允许工作台同源页面修改本地数据", "ORIGIN_FORBIDDEN");
        }
      }
    }
    await next();
  });
  app.use("/api/*", bodyLimit({
    maxSize: 8 * 1024 * 1024,
    onError: (c) => apiErrorResponse(c, new ApiError(413, "请求体超过 8 MiB", "BODY_TOO_LARGE")),
  }));

  app.get("/api/topics", (c) => c.json({
    topics: repo.listTopics(c.req.query("includeArchived") === "true")
      .map((topic) => ({ ...topic, progress: progress(repo.listNodes(topic.id)) })),
    discoveryEnabled: deps.config.discoveryEnabled,
  }));
  app.post("/api/topics", async (c) => {
    const input = await parseBody(c, topicInput);
    const existing = repo.getTopic(input.name);
    const domainType = input.domainType ?? existing?.domain_type ?? "OPEN_TECH";
    if (existing && existing.domain_type !== domainType) {
      throw new ApiError(409, `主题已按 ${existing.domain_type} 初始化`, "DOMAIN_CONFLICT");
    }
    if (existing?.archived_at) throw new ApiError(409, "该名称的主题已归档，请先恢复", "TOPIC_ARCHIVED");
    const key = existing?.name ?? input.name;
    if (buildingTopics.has(key) || (existing && previewingTopics.has(existing.id))) {
      throw new ApiError(409, "正在生成该主题的路线", "CURRICULUM_IN_PROGRESS");
    }
    const needsNetwork = input.refresh || !existing || repo.listNodes(existing.id).length === 0;
    const planning = curriculumDependencies(domainType, needsNetwork);
    buildingTopics.add(key);
    try {
      const result = await initializeCurriculum({
        ...input, name: key, domainType, directory: config.outputDir,
      }, planning);
      return c.json({ topic: result.topic, nodes: result.nodes, anchors: result.anchors, run: result.run }, existing ? 200 : 201);
    } catch (error) {
      log(`路线生成未完成 · ${error instanceof Error ? error.message : String(error)}`);
      throw new ApiError(502, "路线生成未完成，可在审计中查看运行记录", "CURRICULUM_FAILED");
    } finally {
      buildingTopics.delete(key);
    }
  });
  app.patch("/api/topics/:topicId", async (c) => {
    const input = await parseBody(c, topicPatch);
    const topic = requireTopic(repo, c.req.param("topicId"));
    if (buildingTopics.has(topic.name) && (input.name !== undefined || input.background !== undefined || input.archived !== undefined)) {
      throw new ApiError(409, "正在生成该主题的路线，请稍后修改", "CURRICULUM_IN_PROGRESS");
    }
    return c.json({ topic: repo.updateTopic(topic.id, input) });
  });
  app.get("/api/topics/:topicId/curriculum-preview", (c) => {
    const topic = requireTopic(repo, c.req.param("topicId"));
    return c.json({ preview: repo.getCurriculumPreview(topic.id) ?? null });
  });
  app.post("/api/topics/:topicId/curriculum-preview", async (c) => {
    await parseBody(c, emptyInput);
    const topic = requireTopic(repo, c.req.param("topicId"));
    if (topic.archived_at) throw new ApiError(409, "请先恢复主题再生成路线预览", "TOPIC_ARCHIVED");
    if (buildingTopics.has(topic.name) || previewingTopics.has(topic.id)) {
      throw new ApiError(409, "正在生成该主题的路线", "CURRICULUM_IN_PROGRESS");
    }
    const planning = curriculumDependencies(topic.domain_type, true);
    previewingTopics.add(topic.id);
    try {
      return c.json({ preview: await previewCurriculum(topic.id, planning) });
    } catch (error) {
      if (error instanceof RepositoryConflictError) throw error;
      log(`路线预览未完成 · ${error instanceof Error ? error.message : String(error)}`);
      throw new ApiError(502, "路线预览未完成，可在审计中查看运行记录", "CURRICULUM_FAILED");
    } finally {
      previewingTopics.delete(topic.id);
    }
  });
  app.post("/api/topics/:topicId/curriculum-preview/:previewId/apply", async (c) => {
    await parseBody(c, emptyInput);
    const topic = requireTopic(repo, c.req.param("topicId"));
    const previewId = parseId(c.req.param("previewId"));
    if (buildingTopics.has(topic.name) || previewingTopics.has(topic.id)) {
      throw new ApiError(409, "正在生成该主题的路线", "CURRICULUM_IN_PROGRESS");
    }
    const result = repo.applyCurriculumPreview(topic.id, previewId);
    if (!result) throw new ApiError(404, "找不到该主题的路线预览，请重新生成", "CURRICULUM_PREVIEW_NOT_FOUND");
    return c.json(result);
  });
  app.get("/api/topics/:topicId/issue", (c) => {
    const topic = requireTopic(repo, c.req.param("topicId"));
    const items = repo.listTopicItems(topic.id).sort(recommendOrder).map((item) => ({
      ...viewItem(item),
      adopted: repo.listItemClaims(item.id).some((claim) => claim.confirmed_by_user),
    }));
    const latestRun = repo.listTopicRuns(topic.id).find(({ notices }) => !notices.includes(CURRICULUM_PREVIEW_NOTICE)) ?? null;
    const runItems = latestRun ? repo.listRunItems(latestRun.id).map(viewItem) : [];
    const attempts = latestRun ? repo.listRawAttempts(latestRun.id) : [];
    const rejected = attempts.filter(attempt => attempt.funnel_status?.startsWith("REJECT_")).length;
    return c.json({ topic, items, progress: progress(repo.listNodes(topic.id)), latestRun, runItems, rejected });
  });
  app.get("/api/topics/:topicId/roadmap", (c) => {
    const topicId = parseId(c.req.param("topicId"));
    const roadmap = repo.getLearningRoadmap(topicId);
    if (!roadmap) throw new ApiError(404, "找不到主题", "TOPIC_NOT_FOUND");
    return c.json(roadmap);
  });
  app.post("/api/topics/:topicId/roadmap/:nodeId/notes", async (c) => {
    const topic = requireTopic(repo, c.req.param("topicId"));
    const nodeId = parseId(c.req.param("nodeId"));
    const { text } = await parseBody(c, learningNoteInput);
    const entry = repo.addLearningNote(topic.id, nodeId, text);
    if (!entry) throw new ApiError(404, "找不到该主题的路线节点", "NODE_NOT_FOUND");
    return c.json({ entry }, 201);
  });
  app.patch("/api/topics/:topicId/roadmap/:nodeId", async (c) => {
    const topic = requireTopic(repo, c.req.param("topicId"));
    const nodeId = parseId(c.req.param("nodeId"));
    const { completed, deliverable } = await parseBody(c, learningCompletionInput);
    const node = repo.setLearningCompleted(topic.id, nodeId, completed, deliverable);
    if (!node) throw new ApiError(404, "找不到该主题的路线节点", "NODE_NOT_FOUND");
    return c.json({ node });
  });
  app.get("/api/topics/:topicId/map", (c) => {
    const topic = requireTopic(repo, c.req.param("topicId"));
    const graph = repo.getTopicMap(topic.id);
    if (!graph) throw new ApiError(404, "找不到主题路线", "MAP_NOT_FOUND");
    return c.json({ topic, ...graph });
  });
  app.patch("/api/nodes/:nodeId", async (c) => {
    const id = parseId(c.req.param("nodeId"));
    const input = await parseBody(c, nodePatch);
    const node = repo.updateMapNode(id, input);
    if (!node) throw new ApiError(404, "找不到图谱节点", "NODE_NOT_FOUND");
    return c.json({ node });
  });
  app.post("/api/topics/:topicId/notes", async (c) => {
    const topic = requireTopic(repo, c.req.param("topicId"));
    const input = await parseBody(c, noteInput);
    const node = repo.createNote(topic.id, input);
    if (!node) throw new ApiError(404, "找不到主题", "TOPIC_NOT_FOUND");
    return c.json({ node }, 201);
  });
  app.delete("/api/nodes/:nodeId", (c) => {
    const id = parseId(c.req.param("nodeId"));
    if (!repo.deleteNote(id)) throw new ApiError(404, "找不到个人便签", "NOTE_NOT_FOUND");
    return c.body(null, 204);
  });
  app.get("/api/items/:itemId", (c) => {
    const item = requireItem(repo, c.req.param("itemId"));
    const attempt = repo.getRawAttempt(item.raw_attempt_id);
    const source = attempt?.raw_markdown?.trim() ? attempt : repo.getRawDocument(item.raw_doc_id);
    if (!source?.raw_markdown?.trim()) throw new ApiError(404, "找不到这篇文章的入库正文", "SOURCE_MISSING");
    return c.json({
      item: viewItem(item), raw_markdown: source.raw_markdown, published_at: source.published_at,
      claims: repo.listItemClaims(item.id),
    });
  });
  app.patch("/api/items/:itemId/rating", async (c) => {
    const item = requireItem(repo, c.req.param("itemId"));
    const input = await parseBody(c, ratingInput);
    const { domains } = applyWebFeedback(deps, {
      rate: [`${item.id}=${input.rating}`], banDomain: input.banDomain ? itemDomain(item) : undefined,
    });
    return c.json({ item: viewItem(requireItem(repo, item.id)), domains });
  });
  app.post("/api/items/:itemId/commit-claims", async (c) => {
    const id = parseId(c.req.param("itemId"));
    const { claims } = await parseBody(c, claimInput);
    const result = repo.commitItemClaims(id, claims);
    if (!result) throw new ApiError(404, "找不到文章", "ITEM_NOT_FOUND");
    return c.json({ ...result, item: viewItem(result.item) });
  });
  app.get("/api/highlights", (c) => {
    const topic = requireTopic(repo, c.req.query("topicId"));
    return c.json({ highlights: repo.listHighlights(topic.id) });
  });
  app.post("/api/highlights", async (c) => {
    const { topicId, itemId, quoteText, noteText } = await parseBody(c, highlightInput);
    const topic = requireTopic(repo, topicId);
    const item = requireItem(repo, itemId);
    const highlight = repo.addHighlight({ topic_id: topic.id, item_id: item.id, quote_text: quoteText, note_text: noteText });
    return c.json({ highlight }, 201);
  });
  app.delete("/api/highlights", async (c) => {
    const { id } = await parseBody(c, z.strictObject({ id: idSchema }));
    if (!repo.deleteHighlight(id)) throw new ApiError(404, "找不到这条高亮", "HIGHLIGHT_NOT_FOUND");
    return c.body(null, 204);
  });
  app.post("/api/blacklist", async (c) => {
    const { domain } = await parseBody(c, blacklistInput);
    return c.json({ domains: applyWebFeedback(deps, { banDomain: domain }).domains });
  });

  registerStudyRoutes(app, deps);
  registerRunRoutes(app, deps);
  registerDiscoveryRoutes(app, deps);
  registerTrackRoutes(app, deps);

  const webRoot = resolve(deps.webRoot ?? defaultWebRoot);
  const indexPath = resolve(webRoot, "index.html");
  let assets: ReturnType<typeof serveStatic> | undefined;
  let index: ReturnType<typeof serveStatic> | undefined;
  app.on(["GET", "HEAD"], "*", async (c, next) => {
    if (apiPath(c.req.path)) return next();
    if (!existsSync(indexPath)) return c.text("Kengine 服务已启动。Web 资源尚未构建，请查看 /api/topics 或参阅 README。", 503);
    assets ??= serveStatic({ root: webRoot });
    index ??= serveStatic({ root: webRoot, path: "index.html" });
    return assets(c, async () => {
      const response = await index!(c, next);
      if (response) c.res = response;
    });
  });
  return app;
}
