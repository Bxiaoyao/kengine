import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { parseConfig, type Config } from "../src/config.js";
import { openDatabase, Repository } from "../src/db/index.js";
import { loadDomainBlacklist } from "../src/pipeline/feedback.js";
import type { KnowledgeEnvelope } from "../src/schemas/index.js";
import { createApp } from "../src/server/app.js";

const route = [
  { code: "L1-01", stage: "L1" as const, title: "建立基线", deliverable: "提交基线文档" },
  { code: "L2-01", stage: "L2" as const, title: "对照实验", deliverable: "比较回归记录", prerequisite_ids: ["L1-01"] },
];
const envelope: KnowledgeEnvelope = {
  item_type: "BLOG", title: "基准结果", one_line_summary: "对照实验", knowledge_delta: "固定样本",
  candidate_claims: ["保留控制条件", "记录每次回归"], evidence_quotes: ["完整正文"],
  scores: { total: 8, anti_ad: 9, specificity: 8, novelty: 7, timeliness: 8 },
  payload: { core_thesis: "维护对照", key_tradeoffs: [], counter_intuitive_points: [], applicable_scenarios: [], limitations_or_bias: "输入固定" },
};
const rawMarkdown = `# 原始材料\n\n完整正文\n\n${"这是完整材料中的真实段落。\n".repeat(800)}\n最后一段。`;
const totals = { total_fetched: 1, total_passed: 1, search_api_calls: 0, prompt_tokens: 0, completion_tokens: 0, estimated_cost_cny: 0, duration_ms: 10 };
const plannedNodes = (["L1", "L2", "L3", "L4"] as const).flatMap((stage) => [1, 2].map((index) => ({
  id: `${stage}-0${index}`, stage, title: `阶段 ${stage} 第 ${index} 项`, deliverable: "提交回归日志",
  prerequisite_ids: [] as string[], search_hints: ["固定样本"], status: "active",
})));

async function withCurriculumProvider(directory: string, nodes: typeof plannedNodes, operation: (config: Config, provider: ReturnType<typeof vi.fn<typeof fetch>>) => Promise<void>) {
  const config = parseConfig({ KENGINE_OUTPUT_DIR: directory, TAVILY_API_KEY: "test", OPENAI_API_KEY: "test",
    LLM_MODEL_PLANNER: "test-planner", OPENAI_BASE_URL: "https://models.example.test/v1" });
  const provider = vi.fn<typeof fetch>(async (request) => {
    const target = request instanceof Request ? request.url : String(request);
    if (target.startsWith("https://api.tavily.com/")) {
      return Response.json({ results: [{ url: "https://example.com/kengine-benchmark", title: "评估基准", content: "固定样本并对照错误日志。" }] });
    }
    if (target === "https://models.example.test/v1/chat/completions") {
      return Response.json({ choices: [{ message: { content: JSON.stringify({ nodes }) } }] });
    }
    throw new Error(`Unexpected provider endpoint ${target}`);
  });
  vi.stubGlobal("fetch", provider);
  try {
    await operation(config, provider);
  } finally {
    vi.unstubAllGlobals();
  }
}

function scenario(runTest: (fixtures: { repo: Repository; config: Config; directory: string }) => Promise<void>) {
  return async () => {
    const directory = mkdtempSync(join(tmpdir(), "kengine-server-test-"));
    const db = openDatabase(":memory:");
    const config = parseConfig({ KENGINE_OUTPUT_DIR: directory, KENGINE_DOMAIN_BLACKLIST_PATH: join(directory, "blacklist.json") });
    try {
      await runTest({ repo: new Repository(db), config, directory });
    } finally {
      db.close();
      rmSync(directory, { recursive: true, force: true });
    }
  };
}

function seedReader(repo: Repository) {
  const topic = repo.createTopicWithNodes({ name: "系统评测", domain_type: "OPEN_TECH" }, route);
  const [node, nextNode] = repo.listNodes(topic.id);
  const sourceUrl = "https://example.test/article";
  const firstRun = repo.startRun({ topic_id: topic.id, node_id: node.id });
  const original = repo.recordRawDocument({ run_id: firstRun.id, node_id: node.id, canonical_url: sourceUrl, funnel_status: "FETCH_FAILED" });
  const historicalSource = repo.recordRawDocument({ run_id: firstRun.id, node_id: node.id, canonical_url: "https://example.org/archive", raw_markdown: "完整正文", funnel_status: "PASSED" });
  const previousItem = repo.insertKnowledgeItem({ topic_id: topic.id, node_id: node.id, raw_doc_id: historicalSource.document.id,
    raw_attempt_id: historicalSource.attempt.id, source_url: historicalSource.document.canonical_url, envelope });
  repo.finishRun(firstRun.id, totals);
  const recentRun = repo.startRun({ topic_id: topic.id, node_id: node.id });
  const retry = repo.recordRawDocument({ run_id: recentRun.id, node_id: node.id, canonical_url: sourceUrl,
    raw_markdown: rawMarkdown, published_at: "2026-01-09", funnel_status: "PASSED" });
  expect(retry.document.id).toBe(original.document.id);
  expect(retry.document.raw_markdown).toBeNull();
  const item = repo.insertKnowledgeItem({ topic_id: topic.id, node_id: node.id, raw_doc_id: retry.document.id, raw_attempt_id: retry.attempt.id,
    source_url: sourceUrl, embedding: { identity: "test", vector: [1, 0] }, envelope });
  repo.finishRun(recentRun.id, totals);
  return { topic, node, nextNode, item, previousItem, recentRun };
}

function input(method: string, body: unknown, header: HeadersInit = {}): RequestInit {
  const headers = new Headers(header);
  headers.set("content-type", "application/json");
  return { method, headers, body: JSON.stringify(body) };
}

describe("Phase 2 REST service", () => {
  it("renames, pins, archives, and restores a topic while retaining its route and learning data", scenario(async ({ repo, config }) => {
    const { topic, node, item } = seedReader(repo);
    const other = repo.createTopicWithNodes({ name: "另一个主题", domain_type: "OPEN_TECH" }, route);
    const learningNote = repo.addLearningNote(topic.id, node.id, "保留已有笔记");
    const personal = repo.createNote(topic.id, { title: "我的图谱便签" });
    const provider = vi.fn<typeof fetch>(async () => { throw new Error("Metadata changes must not call a provider"); });
    const app = createApp({ repo, config, fetch: provider });
    const url = `/api/topics/${topic.id}`;
    const readTopics = async (includeArchived = false) => (await (await app.request(`/api/topics${includeArchived ? "?includeArchived=true" : ""}`)).json()).topics;
    const patch = (body: unknown) => app.request(url, input("PATCH", body));
    const currentNodes = repo.listNodes(topic.id);
    expect((await patch({})).status).toBe(400);
    expect((await patch({ name: "  " })).status).toBe(400);
    expect((await patch({ name: other.name, background: "冲突后应回滚" })).status).toBe(409);
    expect((await patch({ name: other.id })).status).toBe(409);
    expect(repo.getTopic(topic.id)).toEqual(topic);
    const renamed = await patch({ name: "  新标题  ", background: "  复习基础，完成实验  ", pinned: true });
    expect(renamed.status).toBe(200);
    const pinned = (await renamed.json()).topic;
    expect(pinned).toMatchObject({ id: topic.id, name: "新标题", user_background: "复习基础，完成实验", pinned_at: expect.any(String), archived_at: null });
    expect((await readTopics()).map(({ id }: { id: string }) => id)).toEqual([topic.id, other.id]);
    expect((await (await patch({ pinned: true })).json()).topic.pinned_at).toBe(pinned.pinned_at);
    expect(await (await patch({ archived: true })).json()).toMatchObject({ topic: { archived_at: expect.any(String), pinned_at: pinned.pinned_at } });
    expect((await readTopics()).map(({ id }: { id: string }) => id)).toEqual([other.id]);
    expect(await readTopics(true)).toEqual([expect.objectContaining({ id: other.id }), expect.objectContaining({ id: topic.id, archived_at: expect.any(String) })]);
    expect((await app.request("/api/topics", input("POST", { name: pinned.name }))).status).toBe(409);
    expect((await app.request(`${url}/curriculum-preview`, input("POST", {}))).status).toBe(409);
    expect((await patch({ archived: false, pinned: false, background: null })).status).toBe(200);
    expect(repo.getTopic(topic.id)).toMatchObject({ name: "新标题", archived_at: null, pinned_at: null, user_background: null });
    const roadmap = await (await app.request(`${url}/roadmap`)).json();
    expect(roadmap.entries).toContainEqual(learningNote);
    expect(roadmap.items).toContainEqual(expect.objectContaining({ id: item.id, node_id: node.id }));
    expect(roadmap.anchors).toEqual([]);
    expect(repo.getNodeById(personal!.id)).toEqual(personal);
    expect(repo.listNodes(topic.id)).toEqual(currentNodes);
    expect(provider).not.toHaveBeenCalled();
  }));

  it("generates an audited draft and applies it only by ID while retaining progress, material, and notes", scenario(async ({ repo, directory }) => {
    const { topic, node, nextNode, item, recentRun } = seedReader(repo);
    const other = repo.createTopicWithNodes({ name: "别的主题", domain_type: "OPEN_TECH" }, route);
    const retired = { ...route[1], code: "L2-02", title: "旧的路线节点" };
    repo.replaceCurriculum(topic.id, [...route, retired]);
    const retiredId = repo.getNode(topic.id, retired.code)!.id;
    const retiredNote = repo.addLearningNote(topic.id, retiredId, "旧节点笔记");
    const keptNote = repo.addLearningNote(topic.id, node.id, "保留节点笔记");
    const removedNote = repo.addLearningNote(topic.id, nextNode.id, "本轮被省略节点的笔记");
    const personal = repo.createNote(topic.id, { title: "我的图谱便签", pos_x: 50, pos_y: 100 });
    const originalAnchors = [{ url: "https://example.test/previous-anchor", title: "原锚点", snippet: "原证据", source_adapter: "tavily" }];
    repo.replaceCurriculum(topic.id, route, { background: "使用固定样本", anchors: originalAnchors });
    const original = repo.getLearningRoadmap(topic.id);
    const planned = plannedNodes.map((candidate) => {
      if (candidate.id === "L2-01") return { ...candidate, id: "L2-03", prerequisite_ids: ["L2-02"] };
      if (candidate.id === node.code) return { ...candidate, status: "locked" };
      return candidate;
    });
    await withCurriculumProvider(directory, planned, async (config, provider) => {
      const app = createApp({ repo, config, fetch: provider, log: () => {} });
      const url = `/api/topics/${topic.id}/curriculum-preview`;
      expect(await (await app.request(url)).json()).toEqual({ preview: null });
      const response = await app.request(url, input("POST", {}));
      expect(response.status, await response.clone().text()).toBe(200);
      const { preview } = await response.json();
      expect(preview).toMatchObject({
        id: expect.any(String), created_at: expect.any(String),
        anchors: [expect.objectContaining({ url: "https://example.com/kengine-benchmark" })],
      });
      expect(preview.nodes).toContainEqual(expect.objectContaining({ code: "L2-03", prerequisite_ids: ["L2-04"] }));
      expect(preview.changes).toEqual(expect.arrayContaining([
        { kind: "updated", code: node.code, previous_title: node.title, title: planned[0].title },
        { kind: "removed", code: nextNode.code, title: nextNode.title },
        expect.objectContaining({ kind: "added", code: "L2-04" }),
      ]));
      expect(repo.getLearningRoadmap(topic.id)).toEqual(original);
      expect((await (await app.request(`/api/topics/${topic.id}/issue`)).json()).latestRun.id).toBe(recentRun.id);
      expect(repo.listTopicRuns(topic.id)[0]).toMatchObject({ node_id: null, search_api_calls: 3,
        notices: ["路线预览"], stage_timings_ms: expect.objectContaining({ "stage0.preview.curriculum": expect.any(Number) }) });
      expect(provider).toHaveBeenCalledTimes(4);
      expect(await (await app.request(url)).json()).toEqual({ preview });
      expect((await app.request(`/api/topics/${other.id}/curriculum-preview/${preview.id}/apply`, input("POST", {}))).status).toBe(404);
      expect(repo.setLearningCompleted(topic.id, node.id, true)?.status).toBe("mastered");
      expect(repo.setLearningCompleted(topic.id, nextNode.id, true)?.status).toBe("mastered");
      await app.request(`/api/topics/${topic.id}`, input("PATCH", { pinned: true }));
      const applyUrl = `${url}/${preview.id}/apply`;
      const applied = await app.request(applyUrl, input("POST", {}));
      expect(applied.status, await applied.clone().text()).toBe(200);
      expect(await applied.json()).toMatchObject({ topic: { id: topic.id, user_background: "使用固定样本", pinned_at: expect.any(String) },
        nodes: expect.arrayContaining([expect.objectContaining({ id: node.id, status: "mastered" })]) });
      expect(provider).toHaveBeenCalledTimes(4);
      expect((await app.request(applyUrl, input("POST", {}))).status).toBe(404);
      expect(await (await app.request(url)).json()).toEqual({ preview: null });
      const roadmap = await (await app.request(`/api/topics/${topic.id}/roadmap`)).json();
      expect(roadmap.nodes).toHaveLength(8);
      expect(roadmap.anchors).toEqual(preview.anchors);
      expect(roadmap.entries).toContainEqual(keptNote);
      expect(roadmap.archived_entries).toEqual(expect.arrayContaining([
        { ...retiredNote, node_title: retired.title, node_code: retired.code },
        { ...removedNote, node_title: nextNode.title, node_code: nextNode.code },
        expect.objectContaining({ node_id: nextNode.id, kind: "completed" }),
      ]));
      expect(roadmap.items).toContainEqual(expect.objectContaining({ id: item.id, node_id: node.id }));
      expect(repo.getNodeById(personal!.id)).toEqual(personal);
    });
  }));

  it("invalidates drafts when the goal, archive status, or live curriculum changes", scenario(async ({ repo, directory }) => {
    const { topic } = seedReader(repo);
    await withCurriculumProvider(directory, plannedNodes, async (config, provider) => {
      const app = createApp({ repo, config, fetch: provider, log: () => {} });
      const topicUrl = `/api/topics/${topic.id}`;
      const url = `${topicUrl}/curriculum-preview`;
      for (const change of [
        async () => { await app.request(topicUrl, input("PATCH", { background: "新目标" })); },
        async () => {
          await app.request(topicUrl, input("PATCH", { archived: true }));
          await app.request(topicUrl, input("PATCH", { archived: false }));
        },
        () => { repo.replaceCurriculum(topic.id, [{ ...route[0], title: "另一个入口更新的路线" }]); },
      ]) {
        const created = await app.request(url, input("POST", {}));
        expect(created.status).toBe(200);
        const { preview } = await created.json();
        await change();
        expect(await (await app.request(url)).json()).toEqual({ preview: null });
        const nodes = repo.listNodes(topic.id);
        expect((await app.request(`${url}/${preview.id}/apply`, input("POST", {}))).status).toBe(409);
        expect(repo.listNodes(topic.id)).toEqual(nodes);
      }
    });
  }));

  it("serves the entire accepted attempt and keeps cumulative issue items separate from the latest run", scenario(async ({ repo, config, directory }) => {
    const { topic, item, previousItem, recentRun } = seedReader(repo);
    const app = createApp({ repo, config, webRoot: directory });
    const response = await app.request(`/api/items/${item.id}`);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const article = await response.json();
    expect(article.raw_markdown).toBe(rawMarkdown);
    expect(article.published_at).toBe("2026-01-09");
    expect(article.item).toMatchObject({ id: item.id, is_read: false, annotations: [], quiz: null });
    expect(article.item).not.toHaveProperty("embedding");
    expect(article.claims).toHaveLength(2);
    const issue = await (await app.request(`/api/topics/${topic.id}/issue`)).json();
    expect(issue.latestRun.id).toBe(recentRun.id);
    expect(issue.items).toEqual(expect.arrayContaining([expect.objectContaining({ id: item.id }), expect.objectContaining({ id: previousItem.id })]));
    expect(issue.runItems).toEqual([expect.objectContaining({ id: item.id })]);
  }));

  it("commits only selected claims and marks the article read without completing the node", scenario(async ({ repo, config }) => {
    const { topic, node, item, previousItem } = seedReader(repo);
    const app = createApp({ repo, config });
    const [first, pending] = repo.listItemClaims(item.id);
    const foreign = repo.listItemClaims(previousItem.id)[0];
    const url = `/api/items/${item.id}/commit-claims`;
    const invalid = await app.request(url, input("POST", { claims: [{ id: foreign.id, text: "另一个卡片的论断" }] }));
    expect(invalid.status).toBe(400);
    expect(repo.getKnowledgeItem(item.id)?.is_read).toBe(false);
    const selection = { claims: [{ id: first.id, text: "固定样本并保留对照条件" }] };
    const result = await app.request(url, input("POST", selection));
    expect(result.status).toBe(200);
    const updated = await result.json();
    expect(updated.item).toMatchObject({ id: item.id, is_read: true, read_at: expect.any(String) });
    expect(updated.node).toMatchObject({ id: node.id, status: "active" });
    expect(updated.claims).toEqual([expect.objectContaining({ id: first.id, confirmed_by_user: true, claim_text: "固定样本并保留对照条件" }),
      expect.objectContaining({ id: pending.id, confirmed_by_user: false })]);
    await app.request(url, input("POST", selection));
    expect(repo.listConfirmedClaims(node.id)).toHaveLength(1);
    const { topics } = await (await app.request("/api/topics")).json();
    expect(topics).toEqual([expect.objectContaining({ id: topic.id, progress: { total: 2, mastered: 0, percent: 0 } })]);
  }));

  it("records notes and actual progress transitions without changing article claims or read status", scenario(async ({ repo, config }) => {
    const { topic, node, nextNode, item } = seedReader(repo);
    repo.setNodeStatus(topic.id, nextNode.id, "locked");
    const app = createApp({ repo, config });
    const roadmapUrl = `/api/topics/${topic.id}/roadmap`;
    const firstUrl = `${roadmapUrl}/${encodeURIComponent(node.id)}`;
    const nextUrl = `${roadmapUrl}/${encodeURIComponent(nextNode.id)}`;
    const complete = (url: string, completed: boolean) =>
      app.request(url, input("PATCH", completed ? { completed, deliverable: "  结构图链接  " } : { completed }));
    const roadmap = async () => (await app.request(roadmapUrl)).json();
    const claims = repo.listItemClaims(item.id);

    const initial = await roadmap();
    expect(initial.topic).toEqual(topic);
    expect(initial.nodes).toEqual([node, { ...nextNode, status: "locked" }]);
    expect(initial.items).toContainEqual({
      id: item.id, node_id: node.id, title: item.title, item_type: "BLOG", is_read: false, read_at: null,
    });
    expect(initial.entries).toEqual([]);
    expect((await complete(nextUrl, true)).status).toBe(409);

    const written = await app.request(`${nextUrl}/notes`, input("POST", { text: "  收好对照数据\n记录复测条件  " }));
    expect(written.status).toBe(201);
    const { entry } = await written.json();
    expect(entry).toEqual({
      id: expect.any(String), node_id: nextNode.id, kind: "note",
      text: "收好对照数据\n记录复测条件", created_at: expect.any(String),
    });
    expect((await app.request(firstUrl, input("PATCH", { completed: true }))).status).toBe(400);
    expect((await app.request(firstUrl, input("PATCH", { completed: true, deliverable: "   " }))).status).toBe(400);
    expect((await complete(firstUrl, true)).status).toBe(200);
    expect(repo.getNode(topic.id, nextNode.id)?.status).toBe("locked");
    expect((await (await complete(nextUrl, true)).json()).node.status).toBe("mastered");
    expect((await complete(firstUrl, false)).status).toBe(200);
    expect((await complete(nextUrl, true)).status).toBe(200);
    expect((await (await complete(nextUrl, false)).json()).node.status).toBe("active");
    expect((await complete(nextUrl, false)).status).toBe(200);
    expect((await complete(nextUrl, true)).status).toBe(409);

    const updated = await roadmap();
    expect(updated.entries.map(({ node_id, kind }: { node_id: string; kind: string }) => [node_id, kind])).toEqual([
      [nextNode.id, "reopened"], [node.id, "reopened"], [nextNode.id, "completed"], [node.id, "completed"], [nextNode.id, "note"],
    ]);
    expect(updated.entries.at(-1)).toEqual(entry);
    expect(updated.entries.find(({ kind }: { kind: string }) => kind === "completed").text).toBe("结构图链接");
    expect(updated.items).toEqual(initial.items);
    expect(repo.listItemClaims(item.id)).toEqual(claims);

    const commit = await app.request(`/api/items/${item.id}/commit-claims`, input("POST", {
      claims: [{ id: claims[0].id, text: claims[0].claim_text }],
    }));
    expect(commit.status).toBe(200);
    const read = await roadmap();
    expect(read.nodes[0].status).toBe("active");
    expect(read.items.find(({ id }: { id: string }) => id === item.id)).toMatchObject({ is_read: true, read_at: expect.any(String) });
    expect(read.entries).toEqual(updated.entries);
  }));

  it("scopes roadmap mutations to active curriculum nodes and validates note content", scenario(async ({ repo, config }) => {
    const { topic, node, nextNode } = seedReader(repo);
    const other = repo.createTopicWithNodes({ name: "独立主题", domain_type: "OPEN_TECH" }, route);
    const personal = repo.createNote(topic.id, { title: "我的图谱便签" })!;
    repo.addLearningNote(topic.id, nextNode.id, "归档前的笔记");
    repo.replaceCurriculum(topic.id, [{ ...route[0], status: "locked" }]);
    const app = createApp({ repo, config });
    const roadmapUrl = `/api/topics/${topic.id}/roadmap`;
    const noteUrl = (nodeId: string) => `${roadmapUrl}/${encodeURIComponent(nodeId)}/notes`;
    for (const unavailable of [personal.id, nextNode.id, repo.listNodes(other.id)[0].id]) {
      expect((await app.request(noteUrl(unavailable), input("POST", { text: "笔记" }))).status).toBe(404);
      expect((await app.request(`${roadmapUrl}/${encodeURIComponent(unavailable)}`, input("PATCH", { completed: true, deliverable: "成果" }))).status).toBe(404);
    }
    expect((await app.request(noteUrl(node.id), input("POST", { text: "  \n  " }))).status).toBe(400);
    expect((await app.request(noteUrl(node.id), input("POST", { text: "字".repeat(12_001) }))).status).toBe(400);
    expect((await app.request(`${roadmapUrl}/${encodeURIComponent(node.id)}`, input("PATCH", { completed: true, deliverable: "成果" }))).status).toBe(409);
    expect((await app.request(`${roadmapUrl}/${encodeURIComponent(node.id)}`, input("PATCH", { completed: "true" }))).status).toBe(400);
    expect((await (await app.request(roadmapUrl)).json()).nodes).toEqual([expect.objectContaining({ id: node.id, status: "locked" })]);
    expect((await (await app.request(roadmapUrl)).json()).entries).toEqual([]);
    expect((await (await app.request(`/api/topics/${other.id}/roadmap`)).json()).entries).toEqual([]);
    expect((await app.request("/api/topics/absent/roadmap")).status).toBe(404);
  }));

  it("backfills map positions, persists moves and manages notes and highlights", scenario(async ({ repo, config }) => {
    const { topic, node, nextNode, item } = seedReader(repo);
    const app = createApp({ repo, config });
    const mapUrl = `/api/topics/${topic.id}/map`;
    const graph = await (await app.request(mapUrl)).json();
    expect(graph.nodes.map(({ pos_x }: {pos_x: number }) => pos_x)).toEqual([expect.any(Number), expect.any(Number)]);
    expect(graph.nodes[0].pos_x).toBeLessThan(graph.nodes[1].pos_x);
    expect(graph.edges).toEqual([{ from: node.id, to: nextNode.id }]);
    const nodeUrl = `/api/nodes/${encodeURIComponent(node.id)}`;
    const moved = await app.request(nodeUrl, input("PATCH", { pos_x: 822, pos_y: 175 }));
    expect(moved.status, await moved.clone().text()).toBe(200);
    expect((await moved.json()).node).toMatchObject({ pos_x: 822, pos_y: 175 });
    expect(repo.getNodeById(node.id)).toMatchObject({ pos_x: 822, pos_y: 175 });
    const note = await app.request(`/api/topics/${topic.id}/notes`, input("POST", { title: "记录", note_text: "复测条件" }));
    expect(note.status).toBe(201);
    const noteId = (await note.json()).node.id;
    expect(repo.listNodes(topic.id)).toHaveLength(2);
    expect((await (await app.request(mapUrl)).json()).nodes).toEqual(expect.arrayContaining([expect.objectContaining({ id: noteId, note_text: "复测条件" })]));
    expect((await app.request(nodeUrl, { method: "DELETE" })).status).toBe(400);
    expect((await app.request(`/api/nodes/${noteId}`, { method: "DELETE" })).status).toBe(204);
    const added = await app.request("/api/highlights", input("POST", { topicId: topic.id, itemId: item.id, quoteText: "完整正文", noteText: "下轮再看" }));
    expect(added.status).toBe(201);
    const { highlight } = await added.json();
    const list = await app.request(`/api/highlights?topicId=${topic.id}`);
    expect((await list.json()).highlights).toEqual([expect.objectContaining({ id: highlight.id, quote_text: "完整正文", note_text: "下轮再看" })]);
    expect((await app.request("/api/highlights", input("DELETE", { id: highlight.id }))).status).toBe(204);
    expect(repo.listHighlights(topic.id)).toEqual([]);
  }));

  it("enforces service origin and serves actual SPA assets separately from the API", scenario(async ({ repo, config, directory }) => {
    const { item } = seedReader(repo);
    const webRoot = join(directory, "web");
    mkdirSync(webRoot);
    writeFileSync(join(webRoot, "index.html"), "<title>Kengine Test</title>");
    writeFileSync(join(webRoot, "bundle.js"), "window.kengine = true;");
    const app = createApp({ repo, config, webRoot });
    const spa = await app.request("/issue/article");
    expect(await spa.text()).toContain("Kengine Test");
    expect(spa.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(await (await app.request("/bundle.js")).text()).toBe("window.kengine = true;");
    expect((await app.request("/api/does-not-exist")).status).toBe(404);
    expect((await app.request("/api/topics", { headers: { host: "invalid.example" } })).status).toBe(403);
    expect((await app.request("/api/blacklist", input("POST", { domain: "example.test" }, { origin: "https://invalid.example" }))).status).toBe(403);
    const rating = await app.request(`/api/items/${item.id}/rating`, input("PATCH", { rating: "trash", banDomain: true }, { origin: "http://localhost" }));
    expect(rating.status).toBe(200);
    expect(repo.getKnowledgeItem(item.id)?.user_rating).toBe("trash");
    expect(loadDomainBlacklist(config.domainBlacklistPath)).toEqual(new Set(["example.test"]));
    const publicApp = createApp({ repo, config: { ...config, allowedHosts: ["www.xiwu.site"] }, webRoot });
    expect((await publicApp.request("/api/topics", { headers: { host: "www.xiwu.site" } })).status).toBe(200);
    expect((await publicApp.request("/api/blacklist", input("POST", { domain: "public.example" }, {
      host: "www.xiwu.site", origin: "https://www.xiwu.site",
    }))).status).toBe(200);
  }));

  it("invokes the existing search-anchored route planner when creating a topic", scenario(async ({ repo, directory }) => {
    await withCurriculumProvider(directory, plannedNodes, async (config, providerFetch) => {
      const app = createApp({ repo, config, fetch: providerFetch, log: () => {} });
      const response = await app.request("/api/topics", input("POST", { name: "从锚点规划系统回归", domainType: "OPEN_TECH" }));
      expect(response.status).toBe(201);
      const body = await response.json();
      expect(repo.listNodes(body.topic.id)).toHaveLength(8);
      expect(body.anchors).toEqual([expect.objectContaining({ url: "https://example.com/kengine-benchmark" })]);
      expect(body.run.search_api_calls).toBe(3);
      expect(providerFetch).toHaveBeenCalledTimes(4);
    });
  }));
});
