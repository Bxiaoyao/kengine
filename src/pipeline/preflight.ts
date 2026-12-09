import type { Config } from "../config.js";
import type { DomainType } from "../schemas/index.js";

const modelRequirements = {
  planner: ["LLM_MODEL_PLANNER", "LLM_API_KEY_PLANNER"],
  judge: ["LLM_MODEL_JUDGE", "LLM_API_KEY_JUDGE"],
  extractor: ["LLM_MODEL_EXTRACTOR", "LLM_API_KEY_EXTRACTOR"],
  embedding: ["EMBEDDING_MODEL", "EMBEDDING_API_KEY"],
} as const;

type ModelRole = keyof typeof modelRequirements;

export function assertCommandConfig(
  config: Config,
  command: "init" | "run" | "clip",
  options: { domainType?: DomainType; skipEmbedding?: boolean } = {},
): void {
  const roles: ModelRole[] = command === "clip" ? [] : ["planner"];
  if (command !== "init") {
    roles.push("judge", "extractor");
    if (!options.skipEmbedding) roles.push("embedding");
  }

  const missing: string[] = [];
  for (const role of roles) {
    const [modelSetting, keySetting] = modelRequirements[role];
    const profile = config.models[role];
    if (role === "embedding" && profile.model === "local") continue;
    if (!profile.model) missing.push(modelSetting);
    if (!profile.apiKey) missing.push(`${keySetting}（同源端点可共用 OPENAI_API_KEY）`);
  }

  if (command !== "clip") {
    const { tavily, bocha, serper, github } = config.search;
    const hasWebSearch = Boolean(tavily.apiKey || bocha.apiKey || serper.apiKey);
    const allowsGitHub = !options.domainType || options.domainType === "OPEN_TECH";
    if (!hasWebSearch && !(allowsGitHub && github.apiKey)) {
      missing.push(`至少一个搜索密钥（TAVILY_API_KEY / BOCHA_API_KEY / SERPER_API_KEY${allowsGitHub ? " / GITHUB_TOKEN" : ""}）`);
    }
  }

  if (missing.length) throw new Error(`kengine ${command} 缺少必要配置\n${missing.map((name) => `- ${name}`).join("\n")}`);
}
