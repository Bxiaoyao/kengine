import { createHash } from "node:crypto";
import OpenAI, { APIConnectionTimeoutError, APIError, type ClientOptions } from "openai";
import type { ChatCompletionMessageParam } from "openai/resources/chat/completions";
import { z } from "zod";
import type { Config, ModelProfile } from "../config.js";
import { jsonLengthRepairInstruction, jsonOutputInstruction, jsonRepairInput, jsonRepairInstruction } from "../prompts/repair.js";
import type { Telemetry } from "../telemetry.js";
import { embedLocally, localEmbeddingIdentity } from "./local-embedding.js";

type ChatRole = "planner" | "judge" | "extractor";
type ModelRole = ChatRole | "embedding";

interface CompleteJsonRequest<T> {
  role: ChatRole;
  stage: string;
  system: string;
  input: unknown;
  schema?: z.ZodType<T>;
  parse?: (value: unknown) => T;
  maxTokens?: number;
}

export interface ModelGateway {
  completeJson<T>(request: CompleteJsonRequest<T>): Promise<T>;
  embed(text: string): Promise<number[]>;
  embeddingIdentity(): string;
}

export class ModelOutputError extends Error {
  constructor(
    readonly stage: string,
    readonly attempts: number,
    readonly responseText: string | null,
    readonly issues: readonly string[],
  ) {
    super(`${stage} 的模型输出无效（第 ${attempts} 次）\n${issues.join("\n")}`);
    this.name = "ModelOutputError";
  }
}

class ModelRequestError extends Error {
  constructor(role: ModelRole, endpoint: URL, error: unknown) {
    const status = error instanceof APIError ? error.status : undefined;
    const reason = error instanceof APIConnectionTimeoutError ? "请求超时" :
      status === undefined ? "请求失败" : `HTTP ${status}`;
    super(`${role} 模型调用失败（${endpoint.host}，${reason}）`);
    this.name = "ModelRequestError";
  }
}

interface ConfiguredModel {
  client: OpenAI;
  endpoint: URL;
  model: string;
}

interface GatewayOptions {
  fetch?: ClientOptions["fetch"];
}

const modelEnv: Record<ModelRole, string> = {
  planner: "LLM_MODEL_PLANNER",
  judge: "LLM_MODEL_JUDGE",
  extractor: "LLM_MODEL_EXTRACTOR",
  embedding: "EMBEDDING_MODEL",
};

const keyEnv: Record<ModelRole, string> = {
  planner: "LLM_API_KEY_PLANNER",
  judge: "LLM_API_KEY_JUDGE",
  extractor: "LLM_API_KEY_EXTRACTOR",
  embedding: "EMBEDDING_API_KEY",
};

function modelName(profile: ModelProfile, role: ModelRole): string {
  if (!profile.model) throw new Error(`请配置 ${modelEnv[role]}`);
  return profile.model;
}

function validationIssues(error: unknown): string[] {
  if (error instanceof z.ZodError) {
    return error.issues.map((issue) => {
      const path = issue.path.map((part) => typeof part === "number" ? `[${part}]` : `.${String(part)}`);
      return `$${path.join("")} ${issue.message}`;
    });
  }
  return [error instanceof Error ? error.message : String(error)];
}

function decodeOutput(responseText: string | null): object {
  if (!responseText?.trim()) throw new Error("回复为空，需要一个 JSON 对象");
  const value: unknown = JSON.parse(responseText);
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("JSON 顶层必须是对象");
  }
  return value;
}

export function createModelGateway(config: Config, telemetry: Telemetry, options: GatewayOptions = {}): ModelGateway {
  const clients = new Map<ModelRole, ConfiguredModel>();

  function clientFor(role: ModelRole): ConfiguredModel {
    const existing = clients.get(role);
    if (existing) return existing;

    const profile = config.models[role];
    const model = modelName(profile, role);
    if (!profile.apiKey) throw new Error(`请配置 ${keyEnv[role]} 或同源 OPENAI_API_KEY`);

    const configured = {
      client: new OpenAI({
        apiKey: profile.apiKey,
        baseURL: profile.baseURL,
        timeout: config.modelTimeoutMs,
        maxRetries: 0,
        logLevel: "off",
        fetch: options.fetch,
      }),
      endpoint: new URL(profile.baseURL),
      model,
    };
    clients.set(role, configured);
    return configured;
  }

  return {
    async completeJson<T>(request: CompleteJsonRequest<T>): Promise<T> {
      const { schema, parse } = request;
      const validate = schema ? (value: unknown) => {
        const validated = schema.parse(value);
        return parse ? parse(validated) : validated;
      } : parse;
      if (!validate) throw new TypeError("模型请求必须提供 schema 或 parse");
      const { client, endpoint, model } = clientFor(request.role);
      const { inputCnyPerMillionTokens, outputCnyPerMillionTokens } = config.models[request.role];
      const input = JSON.stringify(request.input);
      if (input === undefined) throw new TypeError("模型输入必须可以序列化为 JSON");

      const attempt = async (number: number, previousError?: ModelOutputError): Promise<T> => {
        const truncated = previousError?.issues.some((issue) => issue.includes("输出上限")) ?? false;
        const system = [request.system, jsonOutputInstruction];
        if (previousError) system.push(jsonRepairInstruction);
        if (truncated) system.push(jsonLengthRepairInstruction);
        const messages: ChatCompletionMessageParam[] = [
          { role: "system", content: system.join("\n\n") },
          { role: "user", content: input },
        ];
        if (previousError) {
          messages.push({
            role: "user",
            content: jsonRepairInput(truncated ? null : previousError.responseText, previousError.issues),
          });
        }

        const maxTokens = truncated && request.maxTokens
          ? Math.max(request.maxTokens, Math.ceil(request.maxTokens * 1.5))
          : request.maxTokens;
        const tokenLimit = endpoint.hostname === "api.openai.com"
          ? { max_completion_tokens: maxTokens }
          : { max_tokens: maxTokens };
        const thinking = config.disableThinking && endpoint.hostname === "api.deepseek.com"
          ? { thinking: { type: "disabled" } }
          : {};
        return telemetry.track({
          kind: "chat",
          provider: endpoint.host,
          stage: request.stage,
          model,
          inputCnyPerMillionTokens,
          outputCnyPerMillionTokens,
        }, async (recordUsage) => {
          const completion = await client.chat.completions.create({
            model,
            messages,
            response_format: { type: "json_object" },
            ...tokenLimit,
            ...thinking,
          }).catch((error: unknown) => {
            throw new ModelRequestError(request.role, endpoint, error);
          });

          recordUsage({
            promptTokens: completion?.usage?.prompt_tokens,
            completionTokens: completion?.usage?.completion_tokens,
          });
          const choice = completion?.choices?.[0];
          const content = choice?.message?.content;
          const responseText = typeof content === "string" ? content : null;
          try {
            if (choice?.finish_reason === "length") throw new Error("回复达到输出上限，返回的 JSON 可能不完整");
            return validate(decodeOutput(responseText));
          } catch (error) {
            throw new ModelOutputError(request.stage, number, responseText, validationIssues(error));
          }
        });
      };

      try {
        return await attempt(1);
      } catch (error) {
        if (!(error instanceof ModelOutputError)) throw error;
        return attempt(2, error).catch((repairError: unknown) => {
          if (!(repairError instanceof ModelRequestError)) throw repairError;
          throw new ModelOutputError(request.stage, 2, error.responseText, [...error.issues, `修复请求失败 ${repairError.message}`]);
        });
      }
    },

    async embed(text: string): Promise<number[]> {
      if (config.models.embedding.model === "local") return embedLocally(text);
      const { client, endpoint, model } = clientFor("embedding");
      return telemetry.track({
        kind: "embedding",
        provider: endpoint.host,
        stage: "embedding",
        model,
        inputCnyPerMillionTokens: config.models.embedding.inputCnyPerMillionTokens,
      }, async (recordUsage) => {
        const response = await client.embeddings.create({ model, input: text, encoding_format: "float" })
          .catch((error: unknown) => {
            throw new ModelRequestError("embedding", endpoint, error);
          });
        recordUsage({ promptTokens: response?.usage?.prompt_tokens ?? response?.usage?.total_tokens });
        const vector = response?.data?.[0]?.embedding;
        if (response?.data?.length !== 1 || !Array.isArray(vector) ||
            !vector.every(Number.isFinite) || !vector.some((value) => value !== 0)) {
          throw new Error("嵌入模型返回无效向量");
        }
        return vector;
      });
    },

    embeddingIdentity(): string {
      const profile = config.models.embedding;
      const model = modelName(profile, "embedding");
      if (model === "local") return localEmbeddingIdentity;
      const { origin, pathname } = new URL(profile.baseURL);
      const endpoint = `${origin}${pathname.replace(/\/+$/u, "")}`;
      return createHash("sha256").update(JSON.stringify([endpoint, model])).digest("hex");
    },
  };
}
