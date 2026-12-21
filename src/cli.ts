#!/usr/bin/env node
import { Command, InvalidArgumentError } from "commander";
import { loadConfig, type Config } from "./config.js";
import { openDatabase, readCurriculumState, Repository, type PipelineRun } from "./db/index.js";
import { createModelGateway } from "./models/index.js";
import { errorMessage } from "./pipeline/collection.js";
import { createEngineContext } from "./pipeline/context.js";
import { applyCurriculum, initializeCurriculum } from "./pipeline/curriculum.js";
import { executeRun, runDiscovery, type EngineContext, type Target } from "./pipeline/engine.js";
import { applyFeedback } from "./pipeline/feedback.js";
import { domainRejectReason, normalizeUrl } from "./pipeline/filter.js";
import { selectDailyNode } from "./pipeline/daily.js";
import { usesStarterSources } from "./pipeline/discovery.js";
import { assertCommandConfig } from "./pipeline/preflight.js";
import { routeClip } from "./pipeline/routing.js";
import { writeDigest } from "./report/index.js";
import { acquireDocument, createSearchAdapters, ManualClipAdapter } from "./search/index.js";
import { domainTypeSchema } from "./schemas/index.js";
import { Telemetry } from "./telemetry.js";

const program = new Command()
  .name("kengine")
  .description("本地知识发现与提纯引擎");

const databaseCommand = program.command("db").description("管理本地 SQLite 数据库");
databaseCommand.command("init")
  .description("初始化或打开 kengine 数据库")
  .action(() => {
    const { databasePath } = loadConfig();
    const database = openDatabase(databasePath);
    database.close();
    console.log(`SQLite 已就绪 ${databasePath}`);
  });

async function withDatabase<T>(operation: (repo: Repository, config: Config) => Promise<T>, config = loadConfig()): Promise<T> {
  const database = openDatabase(config.databasePath);
  try {
    return await operation(new Repository(database), config);
  } finally {
    database.close();
  }
}

const log = (message: string) => console.error(message);

function requireTopic(repo: Repository, name: string) {
  const topic = repo.getTopic(name);
  if (!topic) throw new Error(`找不到主题 ${name}，请先执行 kengine init`);
  return topic;
}

function pipelineContext(repo: Repository, config: Config, skipEmbedding: boolean): EngineContext {
  return createEngineContext(repo, config, { log, skipEmbedding });
}

async function exportRun(run: PipelineRun, target: Target, context: EngineContext): Promise<void> {
  const started = performance.now();
  const { repo, config } = context;
  const runItems = repo.listRunItems(run.id);
  const report = {
    ...target,
    items: runItems,
    nodeItemCount: repo.countNodeItems(target.node.id),
    attempts: repo.listRawAttempts(run.id),
    claims: repo.listCandidateClaims(run.id),
    deadLetters: repo.listDeadLetters(run.id),
  };
  const measured = repo.recordReportPreparation(run.id, Math.round(performance.now() - started));
  console.log(`运行 ${run.id} · 采集 ${run.total_fetched ?? 0} 篇，保留 ${runItems.length} 篇`);
  const path = await writeDigest(config.outputDir, { ...report, run: measured });
  console.log(`报告 ${path}`);
  if (report.deadLetters.some(({ stage }) => stage === "stage1_discovery")) process.exitCode = 1;
}

program.command("init")
  .description("检索领域事实锚点并生成四阶学习路线")
  .argument("<topic>", "主题名称")
  .option("--type <type>", "OPEN_TECH、HIGH_NOISE_OPS 或 CREATIVE_WORKFLOW")
  .option("--bg <profile>", "已有经验与学习目标")
  .option("--refresh", "重新搜索和生成已有路线")
  .option("--from <file>", "导入编辑后的路线 JSON 或 YAML")
  .action(async (topicName: string, options: { type?: string; bg?: string; refresh?: boolean; from?: string }) => {
    const name = topicName.trim();
    if (!name) throw new Error("主题名称不能为空");
    const config = loadConfig();
    const { from } = options;
    if (from) {
      await withDatabase(async (repo) => {
        await applyCurriculum({ name, file: from }, repo);
        console.log(`已导入路线 ${name}`);
      }, config);
      return;
    }
    const existing = readCurriculumState(config.databasePath, name);
    const domainType = domainTypeSchema.parse(options.type ?? existing?.domainType ?? "OPEN_TECH");
    if (existing && domainType !== existing.domainType) throw new Error(`主题已按 ${existing.domainType} 初始化`);
    const needsNetwork = options.refresh || !existing?.hasNodes;
    if (needsNetwork) assertCommandConfig(config, "init", { domainType });
    await withDatabase(async (repo) => {
      const telemetry = new Telemetry();
      const result = await initializeCurriculum({
        name, domainType,
        background: options.bg,
        refresh: options.refresh, directory: config.outputDir,
      }, {
        repo, telemetry, log,
        adapters: needsNetwork ? createSearchAdapters(config, telemetry, log, { domainType }) : [],
        models: createModelGateway(config, telemetry),
      });
      console.log(`${result.topic.name} 路线已保存，共 ${result.nodes.length} 个节点\n${result.path}\n${result.yamlPath}`);
    }, config);
  });

program.command("clip").alias("ingest")
  .description("采集本地文件、文本或公开链接")
  .requiredOption("--topic <name>", "主题名称或 ID")
  .option("--node <code>", "路线节点，如 L3-01")
  .option("--file <path>", "UTF-8 文本或 Markdown 文件")
  .option("--text <text>", "剪藏文本")
  .option("--url <url>", "抓取或标注公开来源链接")
  .option("--title <title>", "剪藏标题")
  .option("--published-at <YYYY-MM-DD>", "已核实的来源发布日期")
  .option("--skip-embedding", "跳过嵌入与 L2 语义去重")
  .action(async (options: { topic: string; node?: string; file?: string; text?: string; url?: string; title?: string; publishedAt?: string; skipEmbedding?: boolean }) => {
    const config = loadConfig();
    const skipEmbedding = options.skipEmbedding ?? false;
    assertCommandConfig(config, "clip", { skipEmbedding });
    await withDatabase(async (repo) => {
      const topic = requireTopic(repo, options.topic);
      const explicitNode = options.node ? repo.getNode(topic.id, options.node) : undefined;
      const activeNodes = explicitNode ? [] : repo.listNodes(topic.id).filter(({ status }) => status === "active");
      if (options.node && !explicitNode) throw new Error(`找不到路线节点 ${options.node}`);
      if (!explicitNode && !activeNodes.length) throw new Error("主题没有活跃节点，请通过 --node 指定节点");
      const candidate = await new ManualClipAdapter().read(options);
      const context = pipelineContext(repo, config, skipEmbedding);
      const needsRoutingBody = !explicitNode && activeNodes.length > 1 && candidate.raw_content === undefined
        && !normalizeUrl(candidate.url).startsWith("urn:kengine:invalid:")
        && !domainRejectReason(candidate.url, context.blacklist);
      const acquired = needsRoutingBody ? await context.telemetry.stage("stage2_routing_fetch", () =>
        acquireDocument(candidate, config, context.telemetry).catch((error: unknown) => ({ ok: false as const, reason: errorMessage(error) })))
        : undefined;
      const body = candidate.raw_content ?? (acquired?.ok ? acquired.markdown : candidate.snippet);
      const node = explicitNode ?? routeClip(activeNodes, candidate.title, body) ?? activeNodes[0];
      const run = await executeRun({ topic, node }, context, async () => [{ candidate, acquired }]);
      console.log(`剪藏节点 ${node.code} · ${node.title}`);
      await exportRun(run, { topic, node }, context);
    }, config);
  });

function parseLimit(value: string): number {
  const limit = Number(value);
  if (!/^\d+$/u.test(value) || !Number.isSafeInteger(limit) || limit < 1) {
    throw new InvalidArgumentError("抓取篇数必须是正整数");
  }
  return limit;
}

function parseAdapters(value: string): string[] {
  const names = value.split(",").map((part) => part.trim().toLowerCase()).filter(Boolean);
  if (!names.length || names.length !== new Set(names).size) {
    throw new InvalidArgumentError("--adapters 需要逗号分隔的去重适配器名，如 bocha,tavily");
  }
  const allowed = new Set(["tavily", "bocha", "serper", "github"]);
  for (const name of names) {
    if (!allowed.has(name)) throw new InvalidArgumentError(`未知搜索适配器 ${name}`);
  }
  return names;
}

program.command("run")
  .description("针对指定路线节点检索、过滤并提纯")
  .requiredOption("--topic <name>", "主题名称或 ID")
  .requiredOption("--node <code>", "路线节点，如 L3-01")
  .option("--limit <number>", "本轮文档上限", parseLimit, 20)
  .option("--incremental", "优先扫描上轮之后的内容")
  .option("--skip-embedding", "跳过嵌入与 L2 语义去重")
  .option("--adapters <names>", "覆盖默认搜索路由，逗号分隔，如 bocha,tavily", parseAdapters)
  .action(async (options: {
    topic: string; node: string; limit: number; incremental?: boolean; skipEmbedding?: boolean; adapters?: string[];
  }) => {
    const config = loadConfig();
    const skipEmbedding = options.skipEmbedding ?? false;
    assertCommandConfig(config, "run", { skipEmbedding });
    const existing = readCurriculumState(config.databasePath, options.topic);
    if (existing) assertCommandConfig(config, "run", { skipEmbedding, domainType: existing.domainType });
    await withDatabase(async (repo) => {
      const topic = requireTopic(repo, options.topic);
      const node = repo.getNode(topic.id, options.node);
      if (!node) throw new Error(`找不到路线节点 ${options.node}`);
      const context = pipelineContext(repo, config, skipEmbedding);
      const adapters = createSearchAdapters(config, context.telemetry, log, {
        domainType: topic.domain_type,
        allow: options.adapters,
        includeSecondaryWeb: usesStarterSources(topic, node, repo),
      });
      const run = await runDiscovery({ topic, node }, context, adapters, {
        limit: options.limit, incremental: options.incremental ?? false,
      });
      await exportRun(run, { topic, node }, context);
    }, config);
  });

program.command("daily")
  .description("按路线进度扫描今天的节点，并写出精选报告")
  .requiredOption("--topic <name>", "主题名称或 ID")
  .option("--limit <number>", "本轮文档上限", parseLimit, 20)
  .option("--skip-embedding", "跳过嵌入与 L2 语义去重")
  .option("--adapters <names>", "覆盖默认搜索路由，逗号分隔，如 bocha,tavily", parseAdapters)
  .action(async (options: {
    topic: string; limit: number; skipEmbedding?: boolean; adapters?: string[];
  }) => {
    const config = loadConfig();
    const skipEmbedding = options.skipEmbedding ?? false;
    assertCommandConfig(config, "run", { skipEmbedding });
    const existing = readCurriculumState(config.databasePath, options.topic);
    if (existing) assertCommandConfig(config, "run", { skipEmbedding, domainType: existing.domainType });
    await withDatabase(async (repo) => {
      const topic = requireTopic(repo, options.topic);
      const node = selectDailyNode(repo.listNodes(topic.id));
      if (!node) throw new Error(`主题 ${topic.name} 没有未完成且前置已掌握的节点`);
      console.log(`今日节点 ${node.code} · ${node.title}`);
      const context = pipelineContext(repo, config, skipEmbedding);
      const adapters = createSearchAdapters(config, context.telemetry, log, {
        domainType: topic.domain_type,
        allow: options.adapters,
        includeSecondaryWeb: usesStarterSources(topic, node, repo),
      });
      const run = await runDiscovery({ topic, node }, context, adapters, {
        limit: options.limit, incremental: true,
      });
      await exportRun(run, { topic, node }, context);
    }, config);
  });

program.command("feedback")
  .description("确认认知论断、评分或拉黑来源域名")
  .option("--approve-claims <items>", "用逗号分隔的知识卡片 ID")
  .option("--ban-domain <domains>", "用逗号分隔的来源域名")
  .option("--rate <item=rating...>", "知识卡片评分，支持 useful、meh、trash、unrated")
  .action(async (options: { approveClaims?: string; banDomain?: string; rate?: string[] }) => {
    await withDatabase(async (repo, config) => {
      const result = await applyFeedback({ repo, blacklistPath: config.domainBlacklistPath }, options);
      console.log(`确认论断 ${result.confirmed} 条，评分 ${result.rated} 项，新增黑名单 ${result.domains.length} 个域名`);
    });
  });

function parsePort(value: string): number {
  const port = Number(value);
  if (!/^\d+$/u.test(value) || !Number.isInteger(port) || port < 0 || port > 65_535) {
    throw new InvalidArgumentError("端口需要是 0–65535 之间的整数");
  }
  return port;
}

program.command("serve")
  .description("启动本地研学与精读工作台")
  .option("--port <port>", "监听端口，0 表示分配空闲端口", parsePort, 3456)
  .option("--host <host>", "监听主机地址", "127.0.0.1")
  .option("--no-open", "启动时不打开浏览器")
  .action(async (options: { port: number; host: string; open: boolean }) => {
    const { startServer } = await import("./server/start.js");
    await startServer(loadConfig(), options);
  });

try {
  await program.parseAsync();
} catch (error) {
  console.error(errorMessage(error));
  process.exitCode = 1;
}
