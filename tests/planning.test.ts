import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { openDatabase, Repository } from "../src/db/index.js";
import { ModelOutputError, type ModelGateway } from "../src/models/index.js";
import { applyCurriculum, initializeCurriculum } from "../src/pipeline/curriculum.js";
import { hashQuery, planQueries } from "../src/pipeline/query-plan.js";
import type { Curriculum, QueryPlan, RawCandidate } from "../src/schemas/index.js";
import type { SearchAdapter } from "../src/search/index.js";
import { Telemetry } from "../src/telemetry.js";

const roadmap: Curriculum = {
  nodes: (["L1", "L2", "L3", "L4"] as const).flatMap((stage, index, stages) => (
    ["01", "02"].map((number) => ({
      id: `${stage}-${number}`,
      stage,
      title: `混合搜索 ${stage}-${number}`,
      deliverable: `提交 ${stage} 查询集上的指标报告`,
      prerequisite_ids: index ? [`${stages[index - 1]}-02`] : [],
      search_hints: ["hybrid RAG", "RRF"],
      status: "active" as const,
    }))
  )),
};

const queryPlan: QueryPlan = {
  queries: [
    { intent_type: "TUTORIAL", query_text: "RRF candidate pool tuning" },
    { intent_type: "BLOG", query_text: "RRF long-tail benchmark" },
    { intent_type: "CASE_STUDY", query_text: "RRF hybrid retrieval production rollout" },
    { intent_type: "CASE_STUDY", query_text: "RRF single route ablation" },
  ],
};

function withDatabase(operation: (repo: Repository, directory: string, db: ReturnType<typeof openDatabase>) => Promise<void>) {
  return async () => {
    const directory = mkdtempSync(join(tmpdir(), "kengine-planning-"));
    const db = openDatabase(":memory:");
    try {
      await operation(new Repository(db), directory, db);
    } finally {
      db.close();
      rmSync(directory, { recursive: true, force: true });
    }
  };
}

function fakeModel(output: (input: unknown) => unknown): ModelGateway {
  return {
    async completeJson(request) {
      const value = output(request.input);
      if (request.schema) {
        const decoded = request.schema.parse(value);
        return request.parse ? request.parse(decoded) : decoded;
      }
      if (request.parse) return request.parse(value);
      throw new Error("Test model requires a schema or parser");
    },
    async embed() { throw new Error("Planner should not embed"); },
    embeddingIdentity() { throw new Error("Planner should not request embedding identity"); },
  };
}

type SearchRequest = Parameters<SearchAdapter["search"]>[0];

function fakeSearch(
  name: string,
  telemetry: Telemetry,
  respond: (request: SearchRequest) => RawCandidate[],
  requests: SearchRequest[] = [],
): SearchAdapter {
  return {
    name,
    search(request) {
      requests.push(request);
      return telemetry.track({ kind: "search", provider: name, stage: request.stage ?? "search" }, async () => respond(request));
    },
  };
}

function anchor(name: string, suffix = "source"): RawCandidate {
  return {
    url: `https://example.test/${suffix}`,
    title: "A benchmark of hybrid search",
    snippet: "Controlled ranking evaluation with fixed candidate pools",
    published_at: new Date().toISOString(),
    source_adapter: name,
  };
}

describe("curriculum grounding", () => {
  it("uses actual searches, preserves anchors, and supports cached YAML and JSON exports", withDatabase(async (repo, directory) => {
    const telemetry = new Telemetry();
    const requests: SearchRequest[] = [];
    const modelInputs: unknown[] = [];
    const deps = {
      repo,
      telemetry,
      adapters: [
        fakeSearch("tavily", telemetry, () => [anchor("tavily"), { ...anchor("tavily", "old"), published_at: "2018-01-01" }], requests),
        fakeSearch("github", telemetry, () => [{
          ...anchor("github", "implementation"), published_at: "2018-01-01", metadata: { updated_at: new Date().toISOString() },
        }], requests),
      ],
      models: fakeModel((input) => { modelInputs.push(input); return roadmap; }),
      log() {},
    };
    const input = { name: "混合搜索", domainType: "OPEN_TECH" as const, background: "熟悉向量检索", directory };
    const result = await initializeCurriculum(input, deps);
    expect(requests).toHaveLength(3);
    expect(requests.map(({ intent }) => intent)).toEqual(["TUTORIAL", "BLOG", "CASE_STUDY"]);
    expect(requests.every(({ query, after, stage }) => query !== input.name && after && stage === "stage0")).toBe(true);
    expect(result.anchors.map(({ source_adapter }) => source_adapter)).toEqual(["tavily", "github"]);
    expect(result.anchors[1]).toMatchObject({ published_at: "2018-01-01T00:00:00.000Z", updated_at: expect.any(String) });
    expect(modelInputs).toEqual([expect.objectContaining({ anchors: result.anchors, user_background: input.background })]);
    expect(repo.listFactAnchors(result.topic.id)).toEqual(result.anchors);
    expect(result.run).toMatchObject({ search_api_calls: 3, total_fetched: 5, total_passed: 2 });
    expect(result.nodes).toHaveLength(8);
    expect(result.path).toBe(join(directory, `curriculum-${result.topic.id}.json`));
    expect(dirname(result.yamlPath)).toBe(join(directory, "curricula"));
    expect(basename(result.yamlPath)).toMatch(/^混合搜索-[a-f0-9]{16}\.yaml$/u);
    const exported = JSON.parse(readFileSync(result.path, "utf8"));
    expect(exported).toEqual({ topic: result.topic, anchors: result.anchors, nodes: roadmap.nodes });
    const yaml = readFileSync(result.yamlPath, "utf8");
    expect(parseYaml(yaml)).toEqual(exported);

    const [priorNode] = result.nodes;
    const historicalRun = repo.startRun({ topic_id: result.topic.id, node_id: priorNode.id });
    exported.nodes = exported.nodes.filter(({ id }: { id: string }) => id !== priorNode.code);
    const edited = JSON.stringify(exported);
    writeFileSync(result.path, edited);
    rmSync(result.yamlPath);
    const backfilled = await initializeCurriculum(input, deps);
    expect(readFileSync(backfilled.path, "utf8")).toBe(edited);
    expect(readFileSync(backfilled.yamlPath, "utf8")).toBe(yaml);

    const editedYaml = `# 手工备注\n${yaml}`;
    writeFileSync(result.yamlPath, editedYaml);
    const cached = await initializeCurriculum(input, deps);
    expect(cached.run).toBeNull();
    expect(requests).toHaveLength(3);
    expect(readFileSync(cached.path, "utf8")).toBe(edited);
    expect(readFileSync(cached.yamlPath, "utf8")).toBe(editedYaml);

    const source = { name: result.topic.id, file: result.path };
    const reduced = await applyCurriculum(source, repo);
    expect(reduced).toHaveLength(7);
    exported.nodes.push({ ...roadmap.nodes[0], id: "L1-03", title: "补充检索验证", status: "mastered" });
    writeFileSync(result.yamlPath, stringifyYaml(exported));
    const applied = await applyCurriculum({ ...source, file: result.yamlPath }, repo);
    expect(applied.find(({ code }) => code === "L1-03")?.status).toBe("mastered");
    expect(repo.getNode(result.topic.id, priorNode.code)).toBeUndefined();
    expect(repo.getRun(historicalRun.id)?.node_id).toBe(priorNode.id);
    expect(repo.listFactAnchors(result.topic.id)).toEqual(result.anchors);

    const refreshed = await initializeCurriculum({ ...input, refresh: true }, deps);
    expect(refreshed.path).toBe(result.path);
    expect(refreshed.yamlPath).toBe(result.yamlPath);
    expect(JSON.parse(readFileSync(refreshed.path, "utf8"))).toEqual(parseYaml(readFileSync(refreshed.yamlPath, "utf8")));
    expect(readFileSync(refreshed.yamlPath, "utf8")).not.toBe(editedYaml);
  }));

  it("uses collision-resistant YAML filenames confined to the curricula directory", withDatabase(async (repo, directory) => {
    const deps = {
      repo,
      telemetry: new Telemetry(),
      adapters: [],
      models: fakeModel(() => { throw new Error("Cached routes need no model"); }),
      log() {},
    };
    const topicNames = ["../路线:示例", "..\\路线?示例"];
    const exports = [];
    for (const name of topicNames) {
      repo.createTopicWithNodes({ name, domain_type: "OPEN_TECH" }, [{ ...roadmap.nodes[0], code: "L1-01" }]);
      exports.push(await initializeCurriculum({ name, domainType: "OPEN_TECH", directory }, deps));
    }
    expect(exports[0].yamlPath).not.toBe(exports[1].yamlPath);
    for (const [index, result] of exports.entries()) {
      expect(dirname(result.yamlPath)).toBe(join(directory, "curricula"));
      expect(basename(result.yamlPath)).toMatch(/^\.\._路线_示例-[a-f0-9]{16}\.yaml$/u);
      expect(parseYaml(readFileSync(result.yamlPath, "utf8")).topic.name).toBe(topicNames[index]);
    }
  }));

  it("requires a single strict YAML document and rejects foreign identities and excessive aliases", withDatabase(async (repo, directory) => {
    const topic = repo.createTopicWithNodes({ name: "路线导入", domain_type: "OPEN_TECH" }, roadmap.nodes.map((node) => ({
      ...node, code: node.id,
    })));
    const prior = repo.listNodes(topic.id);
    const file = join(directory, "route.YML");
    const source = { name: topic.name, file };
    const good = stringifyYaml({ topic, nodes: roadmap.nodes });
    const aliases = Array.from({ length: 40 }, () => "*repeat").join(", ");
    const badRoutes = [
      { yaml: `${good}---\nnodes: []\n`, error: /YAML/u },
      { yaml: `${good}nodes: []\n`, error: /YAML/u },
      { yaml: `${good}extra: &repeat [text]\nrepeat: [${aliases}]\n`, error: /alias/iu },
      { yaml: stringifyYaml({ topic: { id: "foreign" }, nodes: roadmap.nodes }), error: /另一个主题/u },
      { yaml: stringifyYaml({ topic: { name: topic.name }, nodes: roadmap.nodes }), error: /主题 ID/u },
    ];
    for (const { yaml, error } of badRoutes) {
      writeFileSync(file, yaml);
      await expect(applyCurriculum(source, repo)).rejects.toThrow(error);
      expect(repo.listNodes(topic.id)).toEqual(prior);
    }
    writeFileSync(file, good);
    await expect(applyCurriculum(source, repo)).resolves.toEqual(prior);
  }));

  it("uses distinct supported repository searches when GitHub is the only technology adapter", withDatabase(async (repo, directory) => {
    const telemetry = new Telemetry();
    const requests: SearchRequest[] = [];
    const result = await initializeCurriculum({ name: "RRF", domainType: "OPEN_TECH", directory }, {
      repo,
      telemetry,
      adapters: [fakeSearch("github", telemetry, () => [anchor("github")], requests)],
      models: fakeModel(() => roadmap),
      log() {},
    });
    expect(requests.every(({ intent }) => intent === "CASE_STUDY")).toBe(true);
    expect(new Set(requests.map(({ query }) => query)).size).toBe(3);
    expect(result.run?.search_api_calls).toBe(3);
  }));

  it("does not generate an ungrounded route and allows a subsequent retry for the same topic", withDatabase(async (repo, directory, db) => {
    const input = { name: "公开运营复盘", domainType: "HIGH_NOISE_OPS" as const, directory };
    const telemetry = new Telemetry();
    const deps = {
      repo,
      telemetry,
      adapters: [fakeSearch("bocha", telemetry, () => [])],
      models: fakeModel(() => { throw new Error("The model should not be called without anchors"); }),
      log() {},
    };
    await expect(initializeCurriculum(input, deps)).rejects.toThrow("未找到可用的事实锚点");
    const topic = repo.getTopic(input.name)!;
    expect(repo.listNodes(topic.id)).toEqual([]);
    const failedRunId = db.prepare("SELECT id FROM pipeline_runs WHERE topic_id = ?").pluck().get(topic.id) as string;
    expect(repo.listDeadLetters(failedRunId)).toEqual([expect.objectContaining({
      raw_doc_id: null, stage: "stage0.search", error: expect.stringContaining("事实锚点"),
    })]);
    expect(repo.getRun(failedRunId)).toMatchObject({ finished_at: expect.any(String), search_api_calls: 2 });

    const retryTelemetry = new Telemetry();
    const retried = await initializeCurriculum(input, {
      ...deps,
      telemetry: retryTelemetry,
      adapters: [fakeSearch("bocha", retryTelemetry, () => [anchor("bocha")])],
      models: fakeModel(() => roadmap),
    });
    expect(retried.topic.id).toBe(topic.id);
    expect(retried.nodes).toHaveLength(8);
    expect(retried.run?.id).not.toBe(failedRunId);
  }));

  it("persists planning model errors without a raw document and leaves an existing curriculum intact", withDatabase(async (repo, directory, db) => {
    const topic = repo.createTopicWithNodes({ name: "已有主题", domain_type: "OPEN_TECH" }, roadmap.nodes.map((node) => ({
      ...node, code: node.id,
    })));
    const prior = repo.listNodes(topic.id);
    const telemetry = new Telemetry();
    const failure = new ModelOutputError("stage0.curriculum", 2, "{broken", ["无效 JSON"]);
    await expect(initializeCurriculum({ name: topic.name, domainType: topic.domain_type, directory, refresh: true }, {
      repo,
      telemetry,
      adapters: [fakeSearch("tavily", telemetry, () => [anchor("tavily")])],
      models: fakeModel(() => { throw failure; }),
      log() {},
    })).rejects.toBe(failure);
    const runId = db.prepare("SELECT id FROM pipeline_runs WHERE topic_id = ?").pluck().get(topic.id) as string;
    expect(repo.getRun(runId)).toMatchObject({ finished_at: expect.any(String), search_api_calls: 3 });
    expect(repo.listDeadLetters(runId)).toEqual([expect.objectContaining({
      raw_doc_id: null, stage: "stage0.curriculum", response_text: "{broken", attempts: 2,
    })]);
    expect(repo.listNodes(topic.id)).toEqual(prior);
  }));
});

describe("query planning", () => {
  it("enforces intent coverage, negative keywords, practical terms, and frontier date advancement", withDatabase(async (repo) => {
    const topic = repo.createTopicWithNodes({ name: "RAG", domain_type: "OPEN_TECH" }, [{
      code: "L3-01", stage: "L3", title: "混合检索重排", deliverable: "提交 RRF 排序对照结果", search_hints: ["RRF"],
    }]);
    const [node] = repo.listNodes(topic.id);
    const models = fakeModel(() => queryPlan);
    const fresh = await planQueries({ topic, node, frontiers: [], incremental: false }, models);
    expect(fresh).toHaveLength(4);
    expect(new Set(fresh.map(({ intent_type }) => intent_type))).toEqual(new Set(["TUTORIAL", "BLOG", "CASE_STUDY"]));
    expect(fresh[0].query_text).toContain("implementation guide");
    expect(fresh.every(({ query_text }) => query_text.includes("RRF"))).toBe(true);
    expect(fresh.every(({ query_text }) => query_text.includes("-培训 -训练营 -零基础 -加微"))).toBe(true);

    const executedAt = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000).toISOString();
    const prior = repo.addSearchFrontier({
      ...fresh[0], node_id: node.id, adapter_name: "tavily", query_hash: hashQuery(fresh[0].query_text, fresh[0].after),
      executed_at: executedAt, results_fetched: 10, results_passed: 1,
    });
    repo.addSearchFrontier({
      ...fresh[1], node_id: node.id, adapter_name: "tavily", query_hash: hashQuery(fresh[1].query_text, fresh[1].after),
      results_fetched: 10, executed_at: new Date().toISOString(),
    });
    repo.addSearchFrontier({
      ...fresh[0], node_id: node.id, adapter_name: "tavily", query_hash: prior.query_hash,
      executed_at: new Date().toISOString(), results_fetched: 1, results_passed: 1, failure_reason: "HTTP 503",
    });
    const frontiers = repo.listSearchFrontiers(node.id);
    const next = await planQueries({ topic, node, frontiers, incremental: false }, models);
    expect(next[0].after).toBe(executedAt.slice(0, 10));
    expect(next[1].after).toBe(fresh[1].after);
    expect(hashQuery(next[0].query_text, next[0].after)).not.toBe(prior.query_hash);
    expect(hashQuery(" ＲＲＦ  Tuning ", fresh[0].after)).toBe(hashQuery("rrf tuning", fresh[0].after));
    const incremental = await planQueries({ topic, node, frontiers, incremental: true }, fakeModel((input) => {
      expect(input).toMatchObject({ incremental: true });
      return queryPlan;
    }));
    expect(incremental.every(({ after }) => after === executedAt.slice(0, 10))).toBe(true);
  }));

  it("keeps the baseline after a search with no accepted results, including on explicit incremental runs", withDatabase(async (repo) => {
    const topic = repo.createTopicWithNodes({ name: "RAG", domain_type: "OPEN_TECH" }, [{
      code: "L3-01", stage: "L3", title: "混合检索重排", deliverable: "提交 RRF 排序对照结果",
    }]);
    const [node] = repo.listNodes(topic.id);
    const fresh = await planQueries({ topic, node, frontiers: [], incremental: false }, fakeModel(() => queryPlan));
    const prior = repo.addSearchFrontier({
      ...fresh[0], node_id: node.id, adapter_name: "tavily", query_hash: hashQuery(fresh[0].query_text, fresh[0].after),
      results_fetched: 12, results_passed: 0,
    });
    const models = fakeModel((input) => {
      expect(input).toMatchObject({ incremental: false, search_history: [{
        query_text: prior.query_text, results_fetched: 12, results_passed: 0,
      }] });
      return queryPlan;
    });
    for (const incremental of [false, true]) {
      await expect(planQueries({ topic, node, frontiers: [prior], incremental }, models)).resolves.toEqual(fresh);
    }
  }));

  it("rejects unqualified topic queries and angles disguised by date or exclusions", withDatabase(async (repo) => {
    const topic = repo.createTopicWithNodes({ name: "RAG", domain_type: "OPEN_TECH" }, [{
      code: "L3-01", stage: "L3", title: "RRF", deliverable: "提交排序对比报告",
    }]);
    const [node] = repo.listNodes(topic.id);
    const input = { topic, node, frontiers: [], incremental: false };
    const invalidGeneric = ["RAG after:2026-12-07", "RRF -培训", `${queryPlan.queries[1].query_text} -加微`];
    for (const query_text of invalidGeneric) {
      const queries = [{ ...queryPlan.queries[0], query_text }, ...queryPlan.queries.slice(1)];
      await expect(planQueries(input, fakeModel(() => ({ queries })))).rejects.toThrow("可执行子角度");
    }
  }));

  it("appends a deliverable hint when the planned query omits every mechanism term", withDatabase(async (repo) => {
    const topic = repo.createTopicWithNodes({ name: "小红书起号与推广", domain_type: "HIGH_NOISE_OPS" }, [{
      code: "L3-01", stage: "L3", title: "封面标题变体",
      deliverable: "列出封面点击率对照",
      search_hints: ["小红书 封面 点击率"],
    }]);
    const [node] = repo.listNodes(topic.id);
    const plan = await planQueries({ topic, node, frontiers: [], incremental: false }, fakeModel(() => ({
      queries: [
        { intent_type: "TUTORIAL", query_text: "后台数据导出步骤" },
        { intent_type: "BLOG", query_text: "流量来源拆解" },
        { intent_type: "CASE_STUDY", query_text: "封面点击率对照复盘" },
        { intent_type: "CASE_STUDY", query_text: "标题排版前后对比" },
      ],
    })));
    expect(plan[0].query_text).toContain("封面");
    expect(plan[2].query_text).toContain("封面点击率对照复盘");
  }));
});
