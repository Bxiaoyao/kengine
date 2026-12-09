import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import { parseDocument, stringify } from "yaml";
import { z } from "zod";
import { RepositoryConflictError, type CurriculumChange, type CurriculumNode, type CurriculumNodeInput,
  type CurriculumPreview, type FactAnchor, type ManagedTopic, type PipelineRun, type Repository, type Topic } from "../db/index.js";
import { ModelOutputError, type ModelGateway } from "../models/index.js";
import { curriculumPreviewPrompt, curriculumPrompt } from "../prompts/curriculum.js";
import { curriculumNodeSchema, curriculumSchema, type Curriculum, type DomainType, type ItemType, type RawCandidate } from "../schemas/index.js";
import type { SearchAdapter } from "../search/index.js";
import type { Telemetry } from "../telemetry.js";

export interface CurriculumInput {
  name: string;
  domainType: DomainType;
  background?: string;
  directory?: string;
  refresh?: boolean;
}

export interface CurriculumDependencies {
  repo: Repository;
  adapters: SearchAdapter[];
  models: ModelGateway;
  telemetry: Telemetry;
  log: (message: string) => void;
}

export interface InitializedCurriculum {
  topic: ManagedTopic;
  nodes: CurriculumNode[];
  anchors: FactAnchor[];
  path: string;
  yamlPath: string;
  run: PipelineRun | null;
}

type CurriculumPaths = Pick<InitializedCurriculum, "path" | "yamlPath">;
type CurriculumPlan = { nodes: CurriculumNodeInput[]; anchors: FactAnchor[] };

export const CURRICULUM_PREVIEW_NOTICE = "路线预览";

const actionableCurriculumSchema = curriculumSchema.superRefine(({ nodes }, context) => {
  const vague = /^(?:了解|理解|熟悉|掌握|认识|学习|understand\b|learn\b|know\b)/iu;
  const deliverableAction = /(?:提交|输出|编写|实现|构建|制作|交付|对照|测量|运行|验证|build|create|submit|compare|measure|implement|write|publish|run)/iu;
  for (const [index, node] of nodes.entries()) {
    if (vague.test(node.deliverable) && !deliverableAction.test(node.deliverable)) {
      context.addIssue({ code: "custom", path: ["nodes", index, "deliverable"], message: "需要可验收的产物或操作" });
    }
  }
});

const editableCurriculumSchema = actionableCurriculumSchema.safeExtend({ nodes: z.array(curriculumNodeSchema) });

const anchorQueries: Record<DomainType, readonly { terms: string; intent: ItemType; githubTerms?: string }[]> = {
  OPEN_TECH: [
    { terms: "roadmap official documentation implementation examples", intent: "TUTORIAL", githubTerms: "examples in:readme" },
    { terms: "architecture evaluation benchmark failure modes", intent: "BLOG", githubTerms: "benchmark in:readme" },
    { terms: "open source GitHub reference implementation", intent: "CASE_STUDY", githubTerms: "in:name,description,topics" },
  ],
  HIGH_NOISE_OPS: [
    { terms: "系统实操复盘 流量归因 实验数据 -培训 -训练营 -加微", intent: "BLOG" },
    { terms: "可复现项目复盘 点击率 留存 数据前后对照 -卖课 -加微", intent: "CASE_STUDY" },
  ],
  CREATIVE_WORKFLOW: [
    { terms: "实操工作流 分步验收 质量评测", intent: "TUTORIAL" },
    { terms: "制作案例 过程参数 工具链复盘", intent: "CASE_STUDY" },
  ],
};

function selectAnchorAdapter(adapters: SearchAdapter[], domain: DomainType, intent: ItemType, index: number): SearchAdapter {
  if (domain === "OPEN_TECH" && intent === "CASE_STUDY") {
    const github = adapters.find(({ name }) => /^github$/iu.test(name));
    if (github) return github;
  }
  const web = adapters.filter(({ name }) => !/^github$/iu.test(name));
  const preferredNames = domain === "OPEN_TECH" ? /^(?:tavily|exa)$/iu : /^(?:bocha|serper)$/iu;
  const preferred = web.filter(({ name }) => preferredNames.test(name));
  const pool = preferred.length > 0 ? preferred : web.length > 0 ? web : adapters;
  return pool[index % pool.length];
}

function sourceAnchor(candidate: RawCandidate, after: string): FactAnchor | null {
  try {
    const url = new URL(candidate.url);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return null;
    url.hash = "";
    const title = candidate.title.trim().slice(0, 240);
    const snippet = (candidate.snippet.trim() || candidate.raw_content?.trim() || "").slice(0, 800);
    if (!title || !snippet) return null;
    const published = timestamp(candidate.published_at);
    const updated = timestamp(candidate.metadata?.updated_at);
    const latest = Math.max(published ?? -Infinity, updated ?? -Infinity);
    if (Number.isFinite(latest) && latest < Date.parse(after)) return null;
    return {
      url: url.href,
      title,
      snippet,
      source_adapter: candidate.source_adapter,
      ...(published === undefined ? {} : { published_at: new Date(published).toISOString() }),
      ...(updated === undefined ? {} : { updated_at: new Date(updated).toISOString() }),
    };
  } catch {
    return null;
  }
}

function timestamp(date: string | undefined): number | undefined {
  const parsed = Date.parse(date ?? "");
  return Number.isNaN(parsed) ? undefined : parsed;
}

function toNodeInputs({ nodes }: Curriculum) {
  return nodes.map(({ id, ...node }) => ({ ...node, code: id }));
}

function editableNodes(nodes: CurriculumNode[]): Curriculum["nodes"] {
  return nodes.map(({ code, stage, title, deliverable, prerequisite_ids, search_hints, status }) => ({
    id: code, stage, title, deliverable, prerequisite_ids, search_hints, status,
  }));
}

function yamlFilename(topic: Topic): string {
  const sanitized = topic.name.normalize("NFKC").replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/gu, "_");
  const title = Array.from(sanitized).slice(0, 48).join("").trim().replace(/\.+$/u, "").trimEnd() || "topic";
  const prefix = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])\./iu.test(title) ? "topic-" : "";
  const suffix = createHash("sha256").update(topic.id).digest("hex").slice(0, 16);
  return `${prefix}${title}-${suffix}.yaml`;
}

async function writeCurriculumFile(path: string, content: string, replace: boolean): Promise<void> {
  if (!replace) {
    try {
      await writeFile(path, content, { flag: "wx" });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    return;
  }

  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, content, { flag: "wx" });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

async function writeCurriculum(
  directory: string,
  topic: Topic,
  nodes: CurriculumNode[],
  anchors: FactAnchor[],
  replace: boolean,
): Promise<CurriculumPaths> {
  const destination = resolve(directory);
  const yamlDirectory = join(destination, "curricula");
  await mkdir(yamlDirectory, { recursive: true });
  const path = join(destination, `curriculum-${encodeURIComponent(topic.id)}.json`);
  const yamlPath = join(yamlDirectory, yamlFilename(topic));
  const curriculum = { topic, anchors, nodes: editableNodes(nodes) };
  const json = `${JSON.stringify(curriculum, null, 2)}\n`;
  const yaml = stringify(curriculum, { aliasDuplicateObjects: false });
  await writeCurriculumFile(path, json, replace);
  await writeCurriculumFile(yamlPath, yaml, replace);
  return { path, yamlPath };
}

export async function initializeCurriculum(input: CurriculumInput, deps: CurriculumDependencies): Promise<InitializedCurriculum> {
  const { repo } = deps;
  const name = input.name.trim();
  if (!name) throw new Error("主题名称不能为空");
  const directory = input.directory ?? "output";
  const topic = repo.transaction(() => repo.getTopic(name) ?? repo.createTopicWithNodes({
    name, domain_type: input.domainType, user_background: input.background?.trim(),
  }, []));
  if (topic.domain_type !== input.domainType) throw new Error(`主题已按 ${topic.domain_type} 初始化`);

  const nodes = repo.listNodes(topic.id);
  if (nodes.length && !input.refresh) {
    const anchors = repo.listFactAnchors(topic.id);
    const paths = await writeCurriculum(directory, topic, nodes, anchors, false);
    return { topic, nodes, anchors, ...paths, run: null };
  }

  const background = input.background?.trim() ?? topic.user_background;
  const { value, run } = await runCurriculumPlanning({
    topic, nodes, background, save: async ({ nodes: planned, anchors }) => {
      const nodes = repo.replaceCurriculum(topic.id, planned, { anchors, background: background ?? undefined, preserveMastered: true });
      const updatedTopic = repo.getTopic(topic.id) ?? topic;
      const paths = await writeCurriculum(directory, updatedTopic, nodes, anchors, true);
      return { topic: updatedTopic, nodes, anchors, ...paths };
    },
  }, deps);
  return { ...value, run };
}

export async function previewCurriculum(topicId: string, deps: CurriculumDependencies): Promise<CurriculumPreview> {
  const { repo } = deps;
  const basis = repo.getCurriculumBasis(topicId);
  if (!basis || basis.topic.archived_at !== null) throw new RepositoryConflictError("请先恢复主题再生成路线预览");
  const { topic, nodes, revision, reservedCodes } = basis;
  const { value } = await runCurriculumPlanning({
    topic, nodes, background: topic.user_background, reservedCodes,
    save: async ({ nodes: proposed, anchors }) => {
      const guarded = avoidRetiredCodes(proposed, nodes, reservedCodes);
      const statuses = new Map(nodes.map(({ code, status }) => [code, status]));
      const planned = guarded.map((node) => ({ ...node, status: statuses.get(node.code) ?? node.status }));
      return repo.saveCurriculumPreview(topic.id, revision, { nodes: planned, anchors, changes: curriculumChanges(nodes, planned) });
    },
  }, deps);
  return value;
}

async function runCurriculumPlanning<T>(input: {
  topic: Topic;
  nodes: CurriculumNode[];
  background: string | null;
  reservedCodes?: string[];
  save: (plan: CurriculumPlan) => Promise<T>;
}, deps: CurriculumDependencies): Promise<{ value: T; run: PipelineRun }> {
  const { repo, adapters, models, telemetry, log } = deps;
  const { topic, nodes, background, reservedCodes, save } = input;
  const preview = reservedCodes !== undefined;
  if (preview) telemetry.notice(CURRICULUM_PREVIEW_NOTICE);
  const run = repo.startRun({ topic_id: topic.id }, preview ? [CURRICULUM_PREVIEW_NOTICE] : []);
  const stagePrefix = preview ? "stage0.preview" : "stage0";
  let fetched = 0;
  let accepted = 0;
  let value: T;
  let completedRun: PipelineRun;
  let stage = `${stagePrefix}.search`;
  try {
    const anchors = await telemetry.stage(stage, async () => {
      if (!adapters.length) throw new Error("路线锚定需要至少启用一个搜索适配器");
      if (topic.domain_type !== "OPEN_TECH" && adapters.every(({ name }) => /^github$/iu.test(name))) {
        throw new Error("此领域的路线锚定需要支持 Web 搜索的适配器");
      }
      const yearAgo = new Date();
      yearAgo.setUTCFullYear(yearAgo.getUTCFullYear() - 1);
      const after = yearAgo.toISOString().slice(0, 10);
      const settled = await Promise.allSettled(anchorQueries[topic.domain_type].map(async ({ terms, intent, githubTerms }, index) => {
        const adapter = selectAnchorAdapter(adapters, topic.domain_type, intent, index);
        const repoSearch = /^github$/iu.test(adapter.name);
        return adapter.search({
          query: `${topic.name} ${repoSearch ? githubTerms ?? terms : terms}`,
          limit: 4,
          intent: repoSearch ? "CASE_STUDY" : intent,
          after,
          stage: stagePrefix,
        });
      }));

      const sources = new Map<string, FactAnchor>();
      for (const [index, result] of settled.entries()) {
        if (result.status === "rejected") {
          log(`基准检索 ${index + 1} 失败`);
          continue;
        }
        fetched += result.value.length;
        for (const candidate of result.value) {
          const anchor = sourceAnchor(candidate, after);
          if (anchor && !sources.has(anchor.url)) sources.set(anchor.url, anchor);
        }
      }
      if (!sources.size) throw new Error("基准检索未找到可用的事实锚点");
      return Array.from(sources.values());
    });
    accepted = anchors.length;
    stage = `${stagePrefix}.curriculum`;
    const curriculum = await telemetry.stage(stage, () => models.completeJson({
      role: "planner",
      stage,
      system: preview ? curriculumPreviewPrompt : curriculumPrompt,
      input: {
        topic_name: topic.name,
        domain_type: topic.domain_type,
        user_background: background,
        anchors,
        existing_nodes: editableNodes(nodes),
        ...(preview ? { reserved_node_ids: reservedCodes } : {}),
      },
      schema: actionableCurriculumSchema,
      maxTokens: 5000,
    }));
    stage = `${stagePrefix}.persist`;
    value = await telemetry.stage(stage, () => save({ nodes: toNodeInputs(curriculum), anchors }));
  } catch (error) {
    const invalidOutput = error instanceof ModelOutputError ? error : null;
    repo.addDeadLetter({
      run_id: run.id,
      stage,
      error: error instanceof Error ? error.message : String(error),
      response_text: invalidOutput?.responseText,
      attempts: invalidOutput?.attempts,
    });
    throw error;
  } finally {
    completedRun = repo.finishRun(run.id, telemetry.totals(fetched, accepted));
  }
  return { value, run: completedRun };
}

function avoidRetiredCodes(proposed: CurriculumNodeInput[], existing: CurriculumNode[], reservedCodes: string[]): CurriculumNodeInput[] {
  const reserved = new Set(reservedCodes);
  const unavailable = new Set([...reservedCodes, ...proposed.map(({ code }) => code), ...existing.map(({ code }) => code)]);
  const replacements = new Map<string, string>();
  for (const { code, stage } of proposed) {
    if (!reserved.has(code)) continue;
    const replacement = Array.from({ length: 100 }, (_, index) => `${stage}-${String((index + 1) % 100).padStart(2, "0")}`)
      .find((candidate) => !unavailable.has(candidate));
    if (!replacement) throw new Error(`${stage} 阶段没有空余的路线节点编号`);
    unavailable.add(replacement);
    replacements.set(code, replacement);
  }
  return proposed.map((node) => ({
    ...node,
    code: replacements.get(node.code) ?? node.code,
    prerequisite_ids: node.prerequisite_ids?.map((code) => replacements.get(code) ?? code),
  }));
}

function curriculumChanges(existing: CurriculumNode[], planned: CurriculumNodeInput[]): CurriculumChange[] {
  const existingByCode = new Map(existing.map((node, index) => [node.code, { node, index }]));
  const codeById = new Map(existing.map(({ id, code }) => [id, code]));
  const plannedCodes = new Set(planned.map(({ code }) => code));
  const changes: CurriculumChange[] = [];
  for (const [index, { code, title, stage, deliverable, prerequisite_ids, search_hints }] of planned.entries()) {
    const previous = existingByCode.get(code);
    if (!previous) {
      changes.push({ kind: "added", code, title });
      continue;
    }
    const { node } = previous;
    const prerequisites = node.prerequisite_ids.map((reference) => codeById.get(reference) ?? reference);
    if (title !== node.title || stage !== node.stage || deliverable !== node.deliverable || index !== previous.index
      || JSON.stringify(prerequisite_ids) !== JSON.stringify(prerequisites) || JSON.stringify(search_hints) !== JSON.stringify(node.search_hints)) {
      changes.push({ kind: "updated", code, title, ...(title !== node.title ? { previous_title: node.title } : {}) });
    }
  }
  for (const { code, title } of existing) {
    if (!plannedCodes.has(code)) changes.push({ kind: "removed", code, title });
  }
  return changes;
}

export async function applyCurriculum(input: { name: string; file: string }, repo: Repository): Promise<CurriculumNode[]> {
  const topic = repo.getTopic(input.name);
  if (!topic) throw new Error(`找不到主题 ${input.name}`);
  const content = await readFile(input.file, "utf8");
  const source = parseCurriculumFile(input.file, content);
  if (!source || typeof source !== "object" || !("nodes" in source)) throw new Error("路线文件缺少 nodes 字段");
  if ("topic" in source) {
    const metadata = source.topic;
    if (!metadata || typeof metadata !== "object" || !("id" in metadata) || typeof metadata.id !== "string") {
      throw new Error("路线文件中的 topic 必须包含主题 ID");
    }
    if (metadata.id !== topic.id) throw new Error("路线文件属于另一个主题");
  }
  const curriculum = editableCurriculumSchema.parse({ nodes: source.nodes });
  return repo.replaceCurriculum(topic.id, toNodeInputs(curriculum));
}

function parseCurriculumFile(file: string, content: string): unknown {
  const extension = extname(file).toLowerCase();
  if (extension !== ".yaml" && extension !== ".yml") return JSON.parse(content) as unknown;

  const document = parseDocument(content, { strict: true, uniqueKeys: true, schema: "core" });
  const problem = document.errors[0] ?? document.warnings[0];
  if (problem) throw new Error(`无效的路线 YAML · ${problem.message}`);
  return document.toJS({ maxAliasCount: 32 }) as unknown;
}
