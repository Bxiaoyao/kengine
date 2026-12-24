import type { Context } from "hono";
import { z } from "zod";
import type { Config } from "../config.js";
import type { Repository } from "../db/index.js";
import type { ExploreTools } from "../pipeline/explore/external.js";

export interface ServerDependencies {
  repo: Repository;
  config: Config;
  log?: (message: string) => void;
  fetch?: typeof fetch;
  webRoot?: string;
  host?: string;
  allowedHosts?: readonly string[];
  now?: () => Date;
  explore?: ExploreTools;
}

type ApiErrorStatus = 400 | 403 | 404 | 409 | 413 | 415 | 422 | 500 | 502 | 503;

export class ApiError extends Error {
  constructor(readonly status: ApiErrorStatus, message: string, readonly code = "REQUEST_FAILED") {
    super(message);
    this.name = "ApiError";
  }
}

export function apiErrorResponse(context: Context, error: ApiError): Response {
  return context.json({ error: { code: error.code, message: error.message } }, error.status);
}

// Curriculum IDs are scoped as `topic/code`; encode the slash in path segments.
export const idSchema = z.string().min(1).max(200).regex(/^[^\\\p{Cc}]+$/u, "ID 含无效字符");

export function parseId(value: unknown): string {
  const id = idSchema.safeParse(value);
  if (!id.success) throw new ApiError(400, "缺少或提供了无效的 ID", "INVALID_ID");
  return id.data;
}

export async function parseBody<T>(context: Context, schema: z.ZodType<T>): Promise<T> {
  const contentType = context.req.header("content-type")?.split(";", 1)[0].trim().toLowerCase();
  if (contentType !== "application/json") {
    throw new ApiError(415, "请求体需要使用 application/json", "UNSUPPORTED_MEDIA_TYPE");
  }
  let input: unknown;
  try {
    input = await context.req.json();
  } catch {
    throw new ApiError(400, "请求体不是有效的 JSON", "INVALID_JSON");
  }
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((issue) => `${issue.path.join(".") || "请求体"} ${issue.message}`);
    throw new ApiError(400, issues.join("；"), "INVALID_BODY");
  }
  return parsed.data;
}

export function requireTopic(repo: Repository, value: unknown) {
  const id = parseId(value);
  const topic = repo.getTopic(id);
  if (topic?.id !== id) throw new ApiError(404, "找不到主题", "TOPIC_NOT_FOUND");
  return topic;
}

export function requireItem(repo: Repository, value: unknown) {
  const item = repo.getKnowledgeItem(parseId(value));
  if (!item) throw new ApiError(404, "找不到文章", "ITEM_NOT_FOUND");
  return item;
}
