import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parse as parseDotenv } from "dotenv";
import { z } from "zod";

const blankToUndefined = (value: unknown) => {
  if (typeof value !== "string") return value;
  return value.trim() || undefined;
};

const optionalText = z.preprocess(blankToUndefined, z.string().optional());
const decimal = z.string().regex(/^\d+(?:\.\d+)?$/, "使用非负十进制数字")
  .transform(Number).pipe(z.number().nonnegative());
const optionalPrice = z.preprocess(blankToUndefined, decimal.optional());
const httpUrl = z.preprocess(blankToUndefined, z.url({ protocol: /^https?$/ }).optional());
const optionalTimeout = z.preprocess(blankToUndefined, decimal.pipe(z.number().int().positive()).optional());

const envSchema = z.object({
  KENGINE_DB_PATH: optionalText,
  KENGINE_OUTPUT_DIR: optionalText,
  KENGINE_DOMAIN_BLACKLIST_PATH: optionalText,
  KENGINE_ALLOWED_HOSTS: optionalText,
  KENGINE_DISCOVERY: z.preprocess(blankToUndefined, z.enum(["true", "false"]).optional()),
  KENGINE_FETCH_TIMEOUT_MS: optionalTimeout,
  KENGINE_MODEL_TIMEOUT_MS: optionalTimeout,

  OPENAI_API_KEY: optionalText,
  OPENAI_BASE_URL: httpUrl,
  LLM_DISABLE_THINKING: z.preprocess(blankToUndefined, z.enum(["true", "false"]).optional()),
  LLM_MODEL_PLANNER: optionalText,
  LLM_API_KEY_PLANNER: optionalText,
  LLM_BASE_URL_PLANNER: httpUrl,
  LLM_PLANNER_INPUT_CNY_PER_1M_TOKENS: optionalPrice,
  LLM_PLANNER_OUTPUT_CNY_PER_1M_TOKENS: optionalPrice,
  LLM_MODEL_JUDGE: optionalText,
  LLM_API_KEY_JUDGE: optionalText,
  LLM_BASE_URL_JUDGE: httpUrl,
  LLM_JUDGE_INPUT_CNY_PER_1M_TOKENS: optionalPrice,
  LLM_JUDGE_OUTPUT_CNY_PER_1M_TOKENS: optionalPrice,
  LLM_MODEL_EXTRACTOR: optionalText,
  LLM_API_KEY_EXTRACTOR: optionalText,
  LLM_BASE_URL_EXTRACTOR: httpUrl,
  LLM_EXTRACTOR_INPUT_CNY_PER_1M_TOKENS: optionalPrice,
  LLM_EXTRACTOR_OUTPUT_CNY_PER_1M_TOKENS: optionalPrice,
  EMBEDDING_MODEL: optionalText,
  EMBEDDING_API_KEY: optionalText,
  EMBEDDING_BASE_URL: httpUrl,
  EMBEDDING_INPUT_CNY_PER_1M_TOKENS: optionalPrice,

  TAVILY_API_KEY: optionalText,
  TAVILY_CNY_PER_1K_REQUESTS: optionalPrice,
  BOCHA_API_KEY: optionalText,
  BOCHA_CNY_PER_1K_REQUESTS: optionalPrice,
  SERPER_API_KEY: optionalText,
  SERPER_CNY_PER_1K_REQUESTS: optionalPrice,
  GITHUB_TOKEN: optionalText,
  GITHUB_CNY_PER_1K_REQUESTS: optionalPrice,
  JINA_API_KEY: optionalText,
  JINA_CNY_PER_1K_REQUESTS: optionalPrice,
  JINA_READER_ENABLED: z.preprocess(blankToUndefined, z.enum(["true", "false"]).optional()),
  JINA_READER_TIMEOUT_MS: optionalTimeout,
  MAX_RESULTS_PER_DOMAIN: optionalTimeout,
});

export interface ModelProfile {
  apiKey?: string;
  baseURL: string;
  model?: string;
  inputCnyPerMillionTokens?: number;
}

export interface ChatModelProfile extends ModelProfile {
  outputCnyPerMillionTokens?: number;
}

interface SearchServiceProfile {
  apiKey?: string;
  cnyPerThousandRequests?: number;
}

export interface JinaProfile extends SearchServiceProfile {
  enabled: boolean;
  timeoutMs: number;
}

function allowedHosts(value?: string): string[] {
  if (!value) return [];
  const hosts = value.split(",").map((part) => part.trim().toLowerCase().replace(/\.$/u, "")).filter(Boolean);
  for (const host of hosts) {
    if (!/^(?=.{1,253}$)[a-z\d](?:[a-z\d.-]*[a-z\d])?$/u.test(host)) {
      throw new Error(`环境变量配置无效\nKENGINE_ALLOWED_HOSTS 含无效主机名 ${host}`);
    }
  }
  return [...new Set(hosts)];
}

export interface Config {
  databasePath: string;
  outputDir: string;
  domainBlacklistPath: string;
  allowedHosts: string[];
  discoveryEnabled: boolean;
  fetchTimeoutMs: number;
  modelTimeoutMs: number;
  maxResultsPerDomain: number;
  disableThinking: boolean;
  models: {
    planner: ChatModelProfile;
    judge: ChatModelProfile;
    extractor: ChatModelProfile;
    embedding: ModelProfile;
  };
  search: {
    tavily: SearchServiceProfile;
    bocha: SearchServiceProfile;
    serper: SearchServiceProfile;
    github: SearchServiceProfile;
  };
  jina: JinaProfile;
}

export function parseConfig(env: NodeJS.ProcessEnv, directory = process.cwd()): Config {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const details = parsed.error.issues.map((issue) => `${issue.path.join(".")} ${issue.message}`);
    throw new Error(`环境变量配置无效\n${details.join("\n")}`);
  }

  const settings = parsed.data;
  const defaultURL = settings.OPENAI_BASE_URL ?? "https://api.openai.com/v1";
  const defaultOrigin = new URL(defaultURL).origin;
  const databaseFile = settings.KENGINE_DB_PATH ?? "data/kengine.sqlite";

  function routeCredentials(apiKey?: string, overrideURL?: string) {
    const baseURL = overrideURL ?? defaultURL;
    const sharesOrigin = new URL(baseURL).origin === defaultOrigin;
    return { baseURL, apiKey: apiKey ?? (sharesOrigin ? settings.OPENAI_API_KEY : undefined) };
  }

  return {
    databasePath: databaseFile === ":memory:" ? databaseFile : resolve(directory, databaseFile),
    outputDir: resolve(directory, settings.KENGINE_OUTPUT_DIR ?? "output"),
    domainBlacklistPath: resolve(directory, settings.KENGINE_DOMAIN_BLACKLIST_PATH ?? "data/domain_blacklist.json"),
    allowedHosts: allowedHosts(settings.KENGINE_ALLOWED_HOSTS),
    discoveryEnabled: settings.KENGINE_DISCOVERY !== "false",
    fetchTimeoutMs: settings.KENGINE_FETCH_TIMEOUT_MS ?? 12_000,
    modelTimeoutMs: settings.KENGINE_MODEL_TIMEOUT_MS ?? 35_000,
    maxResultsPerDomain: settings.MAX_RESULTS_PER_DOMAIN ?? 2,
    disableThinking: settings.LLM_DISABLE_THINKING === "true",
    models: {
      planner: {
        ...routeCredentials(settings.LLM_API_KEY_PLANNER, settings.LLM_BASE_URL_PLANNER),
        model: settings.LLM_MODEL_PLANNER,
        inputCnyPerMillionTokens: settings.LLM_PLANNER_INPUT_CNY_PER_1M_TOKENS,
        outputCnyPerMillionTokens: settings.LLM_PLANNER_OUTPUT_CNY_PER_1M_TOKENS,
      },
      judge: {
        ...routeCredentials(settings.LLM_API_KEY_JUDGE, settings.LLM_BASE_URL_JUDGE),
        model: settings.LLM_MODEL_JUDGE,
        inputCnyPerMillionTokens: settings.LLM_JUDGE_INPUT_CNY_PER_1M_TOKENS,
        outputCnyPerMillionTokens: settings.LLM_JUDGE_OUTPUT_CNY_PER_1M_TOKENS,
      },
      extractor: {
        ...routeCredentials(settings.LLM_API_KEY_EXTRACTOR, settings.LLM_BASE_URL_EXTRACTOR),
        model: settings.LLM_MODEL_EXTRACTOR,
        inputCnyPerMillionTokens: settings.LLM_EXTRACTOR_INPUT_CNY_PER_1M_TOKENS,
        outputCnyPerMillionTokens: settings.LLM_EXTRACTOR_OUTPUT_CNY_PER_1M_TOKENS,
      },
      embedding: {
        ...routeCredentials(settings.EMBEDDING_API_KEY, settings.EMBEDDING_BASE_URL),
        model: settings.EMBEDDING_MODEL,
        inputCnyPerMillionTokens: settings.EMBEDDING_INPUT_CNY_PER_1M_TOKENS,
      },
    },
    search: {
      tavily: { apiKey: settings.TAVILY_API_KEY, cnyPerThousandRequests: settings.TAVILY_CNY_PER_1K_REQUESTS },
      bocha: { apiKey: settings.BOCHA_API_KEY, cnyPerThousandRequests: settings.BOCHA_CNY_PER_1K_REQUESTS },
      serper: { apiKey: settings.SERPER_API_KEY, cnyPerThousandRequests: settings.SERPER_CNY_PER_1K_REQUESTS },
      github: { apiKey: settings.GITHUB_TOKEN, cnyPerThousandRequests: settings.GITHUB_CNY_PER_1K_REQUESTS },
    },
    jina: {
      apiKey: settings.JINA_API_KEY,
      cnyPerThousandRequests: settings.JINA_CNY_PER_1K_REQUESTS,
      enabled: settings.JINA_READER_ENABLED !== "false",
      timeoutMs: settings.JINA_READER_TIMEOUT_MS ?? 5_000,
    },
  };
}

export function loadConfig(directory = process.cwd(), environment = process.env): Config {
  let fileEnv: Record<string, string> = {};
  try {
    fileEnv = parseDotenv(readFileSync(resolve(directory, ".env"), "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  return parseConfig({ ...fileEnv, ...environment }, directory);
}
