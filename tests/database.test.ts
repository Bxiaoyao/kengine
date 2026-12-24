import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { openDatabase, readCurriculumState, Repository, RepositoryConflictError, RepositoryInputError, type CurriculumNodeInput, type RunTotals } from "../src/db/index.js";
import { migrateLearningJournal, migratePhase2 } from "../src/db/migrate-phase2.js";
import { migrateTopicManagement } from "../src/db/migrate-topics.js";
import { schemaV1, schemaV2, schemaV3, schemaV4 } from "../src/db/schema.js";
import type { KnowledgeEnvelope } from "../src/schemas/index.js";

const seedNode: CurriculumNodeInput = {
  code: "L1-01",
  stage: "L1",
  title: "建立搜索基准",
  deliverable: "输出一份检索指标报告",
  search_hints: ["中文搜索评测", "ranking benchmark"],
};

const envelope: KnowledgeEnvelope = {
  item_type: "BLOG",
  title: "搜索基准分层分析",
  one_line_summary: "比较短尾和长尾检索的表现",
  knowledge_delta: "用分层阈值识别长尾回归",
  candidate_claims: ["分层跑分能定位长尾回归", "跑分前先固定样本集"],
  evidence_quotes: ["长尾查询的 Recall@10 下跌了 12 个百分点。"],
  scores: { specificity: 9, novelty: 8, timeliness: 7, anti_ad: 9, total: 8.4 },
  payload: {
    core_thesis: "先分层再汇总",
    key_tradeoffs: [{ option_a: "汇总", option_b: "分层", verdict: "分层指标能显示长尾回归" }],
    counter_intuitive_points: [],
    applicable_scenarios: ["搜索日志中长尾占比较高"],
    limitations_or_bias: "单一站点的查询分布",
  },
};

const totals: RunTotals = {
  total_fetched: 4,
  total_passed: 1,
  search_api_calls: 2,
  prompt_tokens: 24,
  completion_tokens: 15,
  estimated_cost_cny: 0.03,
  duration_ms: 1200,
  api_calls: [{ provider: "example-search", duration_ms: 400, model: null }],
  stage_timings_ms: { search: 500, extraction: 700 },
  notices: ["第一次调用失败，已完成回退"],
};

const connections: Database.Database[] = [];
const temporaryDirectories: string[] = [];

function connect(filename = ":memory:"): Database.Database {
  const db = openDatabase(filename);
  connections.push(db);
  return db;
}

function localDatabase(): string {
  const directory = mkdtempSync(join(tmpdir(), "kengine-db-"));
  temporaryDirectories.push(directory);
  return join(directory, "nested", "kengine.sqlite");
}

function seed(repo: Repository, topicId = "search") {
  const topic = repo.createTopicWithNodes({ id: topicId, name: `主题 ${topicId}`, domain_type: "OPEN_TECH" }, [seedNode]);
  const [node] = repo.listNodes(topic.id);
  const run = repo.startRun({ topic_id: topic.id, node_id: node.id });
  return { topic, node, run };
}

afterEach(() => {
  for (const db of connections.splice(0)) {
    if (db.open) db.close();
  }
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe("database initialization", () => {
  it("creates the schema and reopens a file with foreign keys and WAL enabled", () => {
    const filename = localDatabase();
    const db = connect(filename);
    const repo = new Repository(db);
    const { topic, run } = seed(repo);
    repo.finishRun(run.id, totals);
    db.close();

    const reopened = connect(filename);
    const reader = new Repository(reopened);
    expect(reopened.pragma("journal_mode", { simple: true })).toBe("wal");
    expect(reopened.pragma("foreign_keys", { simple: true })).toBe(1);
    expect(reopened.pragma("user_version", { simple: true })).toBe(12);
    expect(reopened.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").pluck().all()).toEqual([
      "curriculum_nodes", "curriculum_previews", "dead_letter", "discoveries", "discovery_batches", "discovery_events", "discovery_sources",
      "explore_cache", "explore_runs",
      "knowledge_items", "known_claims", "learning_entries", "learning_questions", "learning_tracks", "pipeline_runs", "practice_attempts",
      "raw_document_attempts", "raw_documents", "reading_progress", "search_frontiers", "study_chats", "topics",
      "track_attach_previews", "track_tasks", "user_highlights",
    ]);
    expect(reader.getTopic(topic.name)).toEqual(topic);
    expect(reader.getRun(run.id)).toEqual(expect.objectContaining(totals));
    expect(reader.getRun(run.id)?.finished_at).toEqual(expect.any(String));
    expect(() => reader.startRun({ topic_id: "unknown" })).toThrow(/FOREIGN KEY/);
  });

  it("rolls back an interrupted schema initialization and rejects a future version", () => {
    const filename = localDatabase();
    connect(filename).close();
    const db = new Database(filename);
    connections.push(db);
    db.exec("DROP TABLE topics; PRAGMA user_version = 0");
    expect(() => openDatabase(filename)).toThrow(/already exists/);
    expect(db.pragma("user_version", { simple: true })).toBe(0);
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'topics'").get()).toBeUndefined();

    db.pragma("user_version = 13");
    expect(() => openDatabase(filename)).toThrow("Unsupported database schema version: 13");
    expect(db.pragma("user_version", { simple: true })).toBe(13);
  });

  it("reads legacy curricula without migrating and preserves legacy rows on upgrade", () => {
    const filename = localDatabase();
    mkdirSync(dirname(filename), { recursive: true });
    const legacy = new Database(filename);
    connections.push(legacy);
    legacy.exec(schemaV1);
    legacy.pragma("user_version = 1");
    legacy.exec(`
      INSERT INTO topics (id, name, domain_type) VALUES ('existing', 'Existing', 'OPEN_TECH');
      INSERT INTO curriculum_nodes (id, topic_id, code, stage, title, deliverable, status, order_index)
      VALUES ('existing/L1-01', 'existing', 'L1-01', 'L1', 'Search basics', 'Search report', 'mastered', 0);
      INSERT INTO pipeline_runs (id, topic_id, node_id, duration_ms, finished_at)
      VALUES ('existing-run', 'existing', 'existing/L1-01', 25, '2026-12-07T08:00:00.000Z');
    `);
    expect(readCurriculumState(filename, "Existing")).toEqual({ domainType: "OPEN_TECH", hasNodes: true });
    expect(legacy.pragma("user_version", { simple: true })).toBe(1);
    legacy.close();

    const migrated = connect(filename);
    const repo = new Repository(migrated);
    expect(migrated.pragma("user_version", { simple: true })).toBe(12);
    expect(repo.getTopic("existing")).toMatchObject({ name: "Existing", domain_type: "OPEN_TECH" });
    expect(repo.getNode("existing", "L1-01")).toMatchObject({ title: "Search basics", status: "mastered" });
    expect(repo.listFactAnchors("existing")).toEqual([]);
    expect(repo.getRun("existing-run")).toMatchObject({ notices: [], duration_ms: 25 });
  });

  it("upgrades a Phase 1 archive idempotently with complete body, score and claims intact", () => {
    const filename = localDatabase();
    mkdirSync(dirname(filename), { recursive: true });
    const old = new Database(filename);
    connections.push(old);
    for (const migration of [schemaV1, schemaV2, schemaV3, schemaV4]) old.exec(migration);
    old.pragma("foreign_keys = ON");
    old.pragma("user_version = 4");
    const body = "原始文章的全部正文。\n\n保留后续段落。";
    const url = "https://example.test/phase-one";
    old.exec(`
      INSERT INTO topics (id,name,domain_type) VALUES ('old','旧主题','OPEN_TECH');
      INSERT INTO curriculum_nodes (id,topic_id,code,stage,title,deliverable,order_index)
      VALUES ('old/L1-01','old','L1-01','L1','旧节点','旧交付物',0);
      INSERT INTO pipeline_runs (id,topic_id,node_id) VALUES ('old-run','old','old/L1-01');
    `);
    old.prepare(`INSERT INTO raw_documents (id,run_id,node_id,canonical_url,raw_markdown,funnel_status)
      VALUES ('old-doc','old-run','old/L1-01',?,?,'PASSED')`).run(url, body);
    old.prepare(`INSERT INTO raw_document_attempts (id,raw_doc_id,run_id,node_id,is_original,is_duplicate,raw_markdown,funnel_status)
      VALUES (1,'old-doc','old-run','old/L1-01',1,0,?,'PASSED')`).run(body);
    old.prepare(`INSERT INTO knowledge_items (id,topic_id,node_id,raw_doc_id,raw_attempt_id,item_type,title,source_url,
        scores_json,knowledge_delta,payload_json,one_line_summary,evidence_quotes_json)
      VALUES ('old-item','old','old/L1-01','old-doc',1,'BLOG',?,?,?,?,?,?,?)`).run(
      envelope.title, url, JSON.stringify(envelope.scores), envelope.knowledge_delta,
      JSON.stringify(envelope.payload), envelope.one_line_summary, JSON.stringify(envelope.evidence_quotes),
    );
    old.exec(`INSERT INTO known_claims (id,node_id,claim_text,source_item_id,confirmed_by_user)
      VALUES ('old-claim','old/L1-01','已确认的旧论断','old-item',1)`);
    old.close();

    const db = connect(filename);
    migratePhase2(db);
    const repo = new Repository(db);
    expect(db.pragma("user_version", { simple: true })).toBe(12);
    expect(db.pragma("foreign_key_check")).toEqual([]);
    expect(repo.getRawAttempt(1)?.raw_markdown).toBe(body);
    expect(repo.listRunItems("old-run")).toEqual([expect.objectContaining({
      id: "old-item", scores: envelope.scores, is_read: false, read_at: null,
      annotations: [], interactive_exhibit: null, quiz: null,
    })]);
    expect(repo.listConfirmedClaims("old/L1-01")).toEqual([expect.objectContaining({ id: "old-claim", confirmed_by_user: true })]);
  });

  it("upgrades an existing Phase 2 database and persists the learning journal across reopen", () => {
    const filename = localDatabase();
    mkdirSync(dirname(filename), { recursive: true });
    const previous = new Database(filename);
    connections.push(previous);
    for (const migration of [schemaV1, schemaV2, schemaV3, schemaV4]) previous.exec(migration);
    migratePhase2(previous);
    previous.pragma("user_version = 5");
    previous.exec(`
      INSERT INTO topics (id, name, domain_type) VALUES ('legacy', 'Existing topic', 'OPEN_TECH');
      INSERT INTO curriculum_nodes (id, topic_id, code, stage, title, deliverable, order_index, status, prerequisite_ids)
      VALUES
        ('legacy-root', 'legacy', 'L1-01', 'L1', 'Baseline', 'Report', 0, 'active', '[]'),
        ('legacy-child', 'legacy', 'L2-01', 'L2', 'Comparison', 'Comparison report', 1, 'locked', '["legacy-root"]'),
        ('legacy-unresolved', 'legacy', 'L2-02', 'L2', 'Further study', 'Notes', 2, 'active', '["unknown"]');
    `);
    previous.close();

    const upgraded = connect(filename);
    const repo = new Repository(upgraded);
    expect(upgraded.pragma("user_version", { simple: true })).toBe(12);
    expect(() => repo.setLearningCompleted("legacy", "legacy-child", true)).toThrow(RepositoryConflictError);
    expect(() => repo.setLearningCompleted("legacy", "legacy-unresolved", true)).toThrow(RepositoryConflictError);
    const note = repo.addLearningNote("legacy", "legacy-child", "  Record the baseline values.  ");
    expect(note).toMatchObject({ kind: "note", text: "Record the baseline values." });
    expect(repo.setLearningCompleted("legacy", "legacy-root", true)?.status).toBe("mastered");
    expect(repo.setLearningCompleted("legacy", "legacy-child", true)?.status).toBe("mastered");
    migrateLearningJournal(upgraded);
    expect(upgraded.pragma("foreign_key_check")).toEqual([]);
    upgraded.close();

    const reopened = new Repository(connect(filename));
    const roadmap = reopened.getLearningRoadmap("legacy");
    expect(roadmap?.nodes.map(({ status }) => status)).toEqual(["mastered", "mastered", "active"]);
    expect(roadmap?.entries).toEqual([
      expect.objectContaining({ node_id: "legacy-child", kind: "completed" }),
      expect.objectContaining({ node_id: "legacy-root", kind: "completed" }),
      note,
    ]);
  });

  it("ignores archived curriculum nodes and leaves missing database paths untouched", () => {
    const filename = localDatabase();
    expect(readCurriculumState(filename, "missing")).toBeUndefined();
    expect(existsSync(dirname(filename))).toBe(false);
    const db = connect(filename);
    const repo = new Repository(db);
    const { topic } = seed(repo);
    expect(readCurriculumState(filename, "missing")).toBeUndefined();
    expect(readCurriculumState(filename, topic.id)).toEqual({ domainType: "OPEN_TECH", hasNodes: true });
    repo.replaceCurriculum(topic.id, []);
    expect(readCurriculumState(filename, topic.name)).toEqual({ domainType: "OPEN_TECH", hasNodes: false });
  });

  it("upgrades a learning journal idempotently and retains a pending curriculum preview across reopen", () => {
    const filename = localDatabase();
    mkdirSync(dirname(filename), { recursive: true });
    const previous = new Database(filename);
    connections.push(previous);
    for (const migration of [schemaV1, schemaV2, schemaV3, schemaV4]) previous.exec(migration);
    migratePhase2(previous);
    migrateLearningJournal(previous);
    previous.pragma("user_version = 6");
    previous.exec(`
      INSERT INTO topics (id, name, domain_type, user_background) VALUES ('journal', '原有主题', 'OPEN_TECH', '旧背景');
      INSERT INTO curriculum_nodes (id, topic_id, code, stage, title, deliverable, order_index, status)
      VALUES ('original-node', 'journal', 'L1-01', 'L1', '基准', '报告', 0, 'mastered');
      INSERT INTO learning_entries (id, topic_id, node_id, kind, text)
      VALUES ('original-note', 'journal', 'original-node', 'note', '基准笔记');
    `);
    previous.close();

    const upgraded = connect(filename);
    migrateTopicManagement(upgraded);
    const repo = new Repository(upgraded);
    expect(repo.getTopic("journal")).toMatchObject({ pinned_at: null, archived_at: null, user_background: "旧背景" });
    const pinned = repo.updateTopic("journal", { pinned: true });
    const basis = repo.getCurriculumBasis("journal")!;
    const preview = repo.saveCurriculumPreview("journal", basis.revision, { nodes: [seedNode], anchors: [], changes: [] });
    upgraded.close();

    const reopened = connect(filename);
    const reader = new Repository(reopened);
    expect(reader.getTopic("journal")).toEqual(pinned);
    expect(reader.getCurriculumPreview("journal")).toEqual(preview);
    const updated = reader.applyCurriculumPreview("journal", preview.id);
    expect(updated?.nodes).toEqual([expect.objectContaining({ id: "original-node", status: "mastered", title: seedNode.title })]);
    expect(reader.getLearningRoadmap("journal")?.entries).toEqual([expect.objectContaining({ id: "original-note", node_id: "original-node" })]);
    expect(reader.getCurriculumPreview("journal")).toBeUndefined();
    expect(reopened.pragma("foreign_key_check")).toEqual([]);
  });
});

describe("repository", () => {
  it("persists non-overlapping map defaults and keeps personal notes out of CLI routes", () => {
    const filename = localDatabase();
    const db = connect(filename);
    const repo = new Repository(db);
    const topic = repo.createTopicWithNodes({ name: "研学图谱", domain_type: "OPEN_TECH" }, [
      seedNode,
      { ...seedNode, code: "L1-02" },
      { ...seedNode, code: "L2-01", stage: "L2", prerequisite_ids: [seedNode.code] },
    ]);
    const [firstId, secondId, thirdId] = repo.listNodes(topic.id).map(({ id }) => id);
    const note = repo.createNote(topic.id, { title: "操作便签", note_text: "复测原文", pos_x: 32, pos_y: 32 })!;
    const initial = repo.getTopicMap(topic.id)!;
    const points = new Map(initial.nodes.map((node) => [node.id, [node.pos_x, node.pos_y]]));
    expect(points.get(firstId)?.[0]).toBe(points.get(secondId)?.[0]);
    expect(points.get(firstId)?.[1]).toBeGreaterThan(points.get(note.id)?.[1] ?? -1);
    expect(points.get(secondId)?.[1]).toBeGreaterThan(points.get(firstId)?.[1] ?? -1);
    expect(points.get(thirdId)?.[0]).toBeGreaterThan(points.get(firstId)?.[0] ?? -1);
    expect(initial.edges).toEqual([{ from: firstId, to: thirdId }]);
    expect(repo.listNodes(topic.id)).toHaveLength(3);
    expect(repo.getNode(topic.id, note.id)).toBeUndefined();
    expect(() => repo.deleteNote(firstId)).toThrow(RepositoryInputError);
    expect(() => repo.updateMapNode(firstId, { pos_x: Infinity })).toThrow(RepositoryInputError);
    repo.updateMapNode(firstId, { pos_x: 123, pos_y: 456 });
    repo.updateMapNode(note.id, { note_text: "更新后的便签" });
    db.close();

    const reopened = new Repository(connect(filename));
    expect(reopened.getTopicMap(topic.id)?.nodes.find(({ id }) => id === firstId)).toMatchObject({ pos_x: 123, pos_y: 456 });
    expect(reopened.getNodeById(note.id)?.note_text).toBe("更新后的便签");
    reopened.replaceCurriculum(topic.id, []);
    expect(readCurriculumState(filename, topic.id)?.hasNodes).toBe(false);
    expect(reopened.getTopicMap(topic.id)?.nodes).toMatchObject([{ id: note.id, node_kind: "NOTE" }]);
    expect(reopened.deleteNote(note.id)).toBe(true);
    expect(reopened.deleteNote(note.id)).toBe(false);
  });

  it("confirms only selected claims, updates the linked node and preserves reader enrichment", () => {
    const repo = new Repository(connect());
    const { topic, node, run } = seed(repo);
    const raw = repo.recordRawDocument({ run_id: run.id, node_id: node.id, canonical_url: "https://example.test/enriched",
      raw_markdown: "保留全文。两段原文。" });
    const annotations = [
      { id: "one", quote: "保留全文。", title: "来源", explain: "讲解", action: "核查" },
      { id: "two", quote: "两段原文。", title: "另一处", explain: "讲解", action: "核查" },
    ];
    const item = repo.insertKnowledgeItem({ topic_id: topic.id, node_id: node.id, raw_doc_id: raw.document.id,
      source_url: raw.document.canonical_url, envelope: { ...envelope, annotations } });
    expect(repo.getKnowledgeItem(item.id)?.annotations).toEqual(annotations);
    const [picked, unpicked] = repo.listItemClaims(item.id);
    expect(() => repo.commitItemClaims(item.id, [{ id: picked.id, text: "应回滚" }, { id: "another-item", text: "无效" }]))
      .toThrow(RepositoryInputError);
    expect(repo.getKnowledgeItem(item.id)?.is_read).toBe(false);
    expect(repo.getNode(topic.id, node.id)?.status).toBe("active");
    expect(repo.listConfirmedClaims(node.id)).toEqual([]);

    const selection = [{ id: picked.id, text: " 已人工校订的论断。 " }];
    const result = repo.commitItemClaims(item.id, selection)!;
    expect(result.item).toMatchObject({ is_read: true, read_at: expect.any(String) });
    expect(result.node.status).toBe("active");
    expect(result.claims).toEqual([
      expect.objectContaining({ id: picked.id, claim_text: "已人工校订的论断。", confirmed_by_user: true }),
      unpicked,
    ]);
    expect(repo.listConfirmedClaims(node.id)).toEqual([result.claims[0]]);
    expect(repo.commitItemClaims(item.id, selection)).toEqual(result);
  });

  it("stores scoped highlights and atomic, source-scoped study exchanges", () => {
    const repo = new Repository(connect());
    function add(scope: ReturnType<typeof seed>, label: string) {
      const canonical_url = `https://example.test/${label}`;
      const raw = repo.recordRawDocument({ run_id: scope.run.id, node_id: scope.node.id, canonical_url });
      return repo.insertKnowledgeItem({ topic_id: scope.topic.id, node_id: scope.node.id, raw_doc_id: raw.document.id,
        source_url: canonical_url, envelope });
    }
    const scope = seed(repo);
    const first = add(scope, "first-study");
    const second = add(scope, "second-study");
    const foreign = add(seed(repo, "other-study"), "foreign-study");
    const topicId = scope.topic.id;
    const highlight = repo.addHighlight({ item_id: first.id, topic_id: topicId, quote_text: " 难点 ", note_text: "个人笔记" });
    expect(highlight.quote_text).toBe("难点");
    expect(repo.listHighlights(topicId)).toEqual([highlight]);
    expect(() => repo.addHighlight({ item_id: foreign.id, topic_id: topicId, quote_text: "跨主题" })).toThrow(RepositoryInputError);
    expect(repo.deleteHighlight(highlight.id)).toBe(true);

    const companion = { scope_type: "COMPANION" as const, topicId, itemId: first.id };
    const synthesis = { scope_type: "SYNTHESIS" as const, topicId, sourceItemIds: [first.id, second.id] };
    const cited = [{ itemId: second.id, title: second.title, index: 2 }];
    const messages = repo.appendStudyExchange(synthesis, "方法差异是什么？", "已对照两篇文章 [2]", cited);
    expect(repo.listStudyMessages({ scope_type: "SYNTHESIS", topicId })).toEqual(messages);
    expect(messages[1]).toMatchObject({ role: "assistant", source_item_ids: [first.id, second.id], citations: cited });
    repo.appendStudyExchange(companion, "这一段的含义？", "看原文 [1]", [{ itemId: first.id, title: first.title, index: 1 }]);
    expect(repo.listStudyMessages(companion).map(({ role }) => role)).toEqual(["user", "assistant"]);
    expect(repo.listStudyMessages({ ...companion, itemId: second.id })).toEqual([]);
    expect(() => repo.appendStudyExchange({ ...synthesis, sourceItemIds: [first.id, foreign.id] }, "问题", "跨主题", []))
      .toThrow(RepositoryInputError);
    expect(repo.listStudyMessages(synthesis)).toEqual(messages);
  });

  it("reserves one rescue attempt while keeping the original rejection audit intact", () => {
    const repo = new Repository(connect());
    const { topic, node, run } = seed(repo);
    const original = repo.recordRawDocument({ run_id: run.id, node_id: node.id, canonical_url: "https://example.test/rescue",
      raw_markdown: "完整原文。", funnel_status: "REJECT_L3_LOW_DELTA", reject_reason: "增量不足" });
    repo.finishRun(run.id, totals);
    const rescueRun = repo.startRun({ topic_id: topic.id, node_id: node.id });
    const retry = repo.createRescueAttempt(original.document.id, rescueRun.id, original.attempt.id);
    expect(retry).toMatchObject({ raw_markdown: "完整原文。", run_id: rescueRun.id, funnel_status: null });
    expect(repo.getRescuableAttempt(original.document.id)).toEqual(original.attempt);
    const collision = repo.startRun({ topic_id: topic.id, node_id: node.id });
    expect(() => repo.createRescueAttempt(original.document.id, collision.id, original.attempt.id)).toThrow(RepositoryConflictError);
    repo.updateRawAttempt(retry.id, { funnel_status: "PASSED" });
    const item = repo.insertKnowledgeItem({ topic_id: topic.id, node_id: node.id, raw_doc_id: original.document.id,
      raw_attempt_id: retry.id, source_url: original.document.canonical_url, envelope });
    expect(repo.getItemForRawDocument(original.document.id)).toEqual(item);
    expect(repo.listRunItems(rescueRun.id)).toEqual([item]);
    expect(repo.listRunItems(run.id)).toEqual([]);
    expect(repo.getRawAttempt(original.attempt.id)).toEqual(original.attempt);
  });

  it("records report preparation only for finished runs and replaces its previous duration", () => {
    const repo = new Repository(connect());
    const { run } = seed(repo);
    expect(() => repo.recordReportPreparation("missing", 10)).toThrow("Unknown pipeline run");
    expect(() => repo.recordReportPreparation(run.id, 10)).toThrow("not finished");
    const finished = repo.finishRun(run.id, totals);

    const recorded = repo.recordReportPreparation(run.id, 40);
    expect(recorded).toEqual({
      ...finished, duration_ms: 1240, stage_timings_ms: { ...finished.stage_timings_ms, stage5_report: 40 },
    });
    expect(repo.recordReportPreparation(run.id, 40)).toEqual(recorded);
    for (const invalid of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => repo.recordReportPreparation(run.id, invalid)).toThrow(RangeError);
    }
    expect(() => repo.recordReportPreparation(run.id, Number.MAX_SAFE_INTEGER)).toThrow(RangeError);
    expect(repo.getRun(run.id)).toEqual(recorded);
    expect(repo.recordReportPreparation(run.id, 0)).toEqual({
      ...finished, duration_ms: 1200, stage_timings_ms: { ...finished.stage_timings_ms, stage5_report: 0 },
    });
  });

  it("rolls back topic creation with invalid nodes and resolves codes only within the topic", () => {
    const repo = new Repository(connect());
    expect(() => repo.createTopicWithNodes({ id: "broken", name: "Broken", domain_type: "OPEN_TECH" }, [
      seedNode, seedNode,
    ])).toThrow(/UNIQUE/);
    expect(repo.getTopic("broken")).toBeUndefined();
    expect(repo.listNodes("broken")).toEqual([]);

    const left = seed(repo, "left");
    const right = repo.createTopicWithNodes({ id: "right", name: "Right", domain_type: "HIGH_NOISE_OPS" }, [
      { ...seedNode, order_index: 1 },
      { ...seedNode, code: "L2-01", stage: "L2", prerequisite_ids: ["L1-01"], order_index: 2 },
    ]);
    expect(repo.getNode(left.topic.id, "L1-01")).toEqual(left.node);
    expect(repo.getNode(right.id, "L1-01")?.id).toBe("right/L1-01");
    expect(repo.getNode(right.id, left.node.id)).toBeUndefined();
    expect(repo.listNodes(right.id).map(({ code }) => code)).toEqual(["L1-01", "L2-01"]);
    expect(repo.getNode(right.id, "right/L2-01")).toMatchObject({
      prerequisite_ids: ["L1-01"], search_hints: seedNode.search_hints,
    });
    expect(() => repo.startRun({ topic_id: right.id, node_id: left.node.id })).toThrow(/FOREIGN KEY/);
  });

  it("records every duplicate attempt without changing the original document", () => {
    const db = connect();
    const repo = new Repository(db);
    const { node, run } = seed(repo);
    const canonical_url = "https://example.test/report";
    const original = repo.recordRawDocument({ run_id: run.id, node_id: node.id, canonical_url, title: "Original" });
    expect(original.isDuplicate).toBe(false);
    repo.updateRawAttempt(original.attempt.id, {
      raw_markdown: "Source body",
      simhash: "0000000000000015",
      funnel_status: "PASSED",
    });
    const sameRun = repo.recordRawDocument({ run_id: run.id, node_id: node.id, canonical_url });
    const second = seed(repo, "second");
    const later = repo.recordRawDocument({
      run_id: second.run.id, node_id: second.node.id, canonical_url, title: "New search title", source_adapter: "search",
    });
    expect(sameRun.isDuplicate).toBe(true);
    expect(later.isDuplicate).toBe(true);
    expect(repo.listRawAttempts(second.run.id)).toEqual([expect.objectContaining({
      raw_doc_id: original.document.id,
      run_id: second.run.id,
      title: "New search title",
      canonical_url,
      funnel_status: "REJECT_L1_DUPLICATE",
      reject_reason: expect.any(String),
    })]);
    expect(repo.listRawAttempts(run.id)).toHaveLength(2);
    expect(db.prepare("SELECT count(*) FROM raw_documents").pluck().get()).toBe(1);
    expect(repo.findRawDocument(canonical_url)).toMatchObject({
      title: "Original", raw_markdown: "Source body", run_id: run.id, funnel_status: "PASSED",
    });
    expect(repo.listSimhashDocuments()).toEqual([{
      id: original.document.id, attempt_id: original.attempt.id, canonical_url, simhash: "0000000000000015",
    }]);
  });

  it.each([
    "FETCH_FAILED", "PROCESSING_FAILED", "EXTRACTION_FAILED",
  ] as const)("retries a URL in status %s and attributes results to the new run", (funnel_status) => {
    const repo = new Repository(connect());
    const first = seed(repo, "first");
    const next = seed(repo, "next");
    const canonical_url = "https://example.test/retry";
    const failed = repo.recordRawDocument({
      run_id: first.run.id,
      node_id: first.node.id,
      canonical_url,
      funnel_status,
      reject_reason: "Timed out",
    });
    const retry = repo.recordRawDocument({ run_id: next.run.id, node_id: next.node.id, canonical_url });
    expect(retry.isDuplicate).toBe(false);
    expect(retry.attempt.is_original).toBe(false);
    expect(repo.findLatestRawAttempt(canonical_url)).toEqual(retry.attempt);
    const item = repo.transaction(() => {
      const result = repo.insertKnowledgeItem({
        topic_id: next.topic.id,
        node_id: next.node.id,
        raw_doc_id: retry.document.id,
        raw_attempt_id: retry.attempt.id,
        source_url: canonical_url,
        envelope,
      });
      repo.updateRawAttempt(retry.attempt.id, { funnel_status: "PASSED", raw_markdown: "A successful retry" });
      return result;
    });
    expect(repo.findRawDocument(canonical_url)).toEqual(failed.document);
    expect(repo.listKnowledgeItems({ run_id: first.run.id })).toEqual([]);
    expect(repo.listKnowledgeItems({ run_id: next.run.id })).toEqual([item]);
    expect(repo.listCandidateClaims(next.run.id).map(({ claim_text }) => claim_text)).toEqual(envelope.candidate_claims);
    expect(repo.recordRawDocument({ run_id: next.run.id, node_id: next.node.id, canonical_url }).isDuplicate).toBe(true);
  });

  it("retains prefetch audit reasons without claiming a canonical URL has been processed", () => {
    const repo = new Repository(connect());
    const { topic, node, run } = seed(repo);
    const canonicalUrl = "https://example.test/eligible-later";
    const audit = { node_id: node.id, canonical_url: canonicalUrl, funnel_status: "REJECT_L0_SPAM" as const,
      reject_reason: "单域名候选超限（上限 2 篇）" };
    const rejected = repo.recordRawDocument({ ...audit, run_id: run.id });
    const next = repo.startRun({ topic_id: topic.id, node_id: node.id });
    const selected = repo.recordRawDocument({ run_id: next.id, node_id: node.id, canonical_url: canonicalUrl });
    expect(selected.document.id).toBe(rejected.document.id);
    expect(selected.isDuplicate).toBe(false);
    repo.updateRawAttempt(selected.attempt.id, { funnel_status: "PASSED", raw_markdown: "已抓取的完整正文" });
    const later = repo.startRun({ topic_id: topic.id, node_id: node.id });
    expect(repo.recordRawDocument({ ...audit, run_id: later.id }).attempt.reject_reason).toBe(audit.reject_reason);
    expect(repo.recordRawDocument({ run_id: later.id, node_id: node.id, canonical_url: canonicalUrl }).isDuplicate).toBe(true);
  });

  it("queries run items separately from the node's cumulative items", () => {
    const repo = new Repository(connect());
    const { topic, node, run } = seed(repo);
    const next = repo.startRun({ topic_id: topic.id, node_id: node.id });
    const other = seed(repo, "other-topic");
    const insert = (scope: typeof other, slug: string) => {
      const sourceUrl = `https://example.test/${slug}`;
      const source = repo.recordRawDocument({ run_id: scope.run.id, node_id: scope.node.id, canonical_url: sourceUrl });
      return repo.insertKnowledgeItem({ topic_id: scope.topic.id, node_id: scope.node.id, raw_doc_id: source.document.id,
        raw_attempt_id: source.attempt.id, source_url: sourceUrl, envelope });
    };
    const first = insert({ topic, node, run }, "first");
    const current = insert({ topic, node, run: next }, "current");
    insert(other, "other");
    expect(repo.listRunItems(next.id)).toEqual([current]);
    expect(repo.listNodeItems(node.id)).toHaveLength(2);
    expect(repo.listNodeItems(node.id)).toEqual(expect.arrayContaining([first, current]));
    expect(repo.countNodeItems(node.id)).toBe(2);
  });

  it("does not let a rejected mirror block the retry of its processing-failed source", () => {
    const repo = new Repository(connect());
    const first = seed(repo, "first");
    const canonical_url = "https://example.test/article";
    const simhash = "0123456789abcdef";
    const source = repo.recordRawDocument({ run_id: first.run.id, node_id: first.node.id, canonical_url, simhash });
    const mirror = repo.recordRawDocument({
      run_id: first.run.id, node_id: first.node.id, canonical_url: "https://mirror.test/article", simhash,
      funnel_status: "REJECT_L1_DUPLICATE", reject_reason: "Matched the original attempt in this run",
    });
    expect(mirror.isDuplicate).toBe(false);
    const originalAudit = repo.updateRawAttempt(source.attempt.id, {
      funnel_status: "PROCESSING_FAILED", reject_reason: "Embedding service unavailable",
    });
    expect(repo.listSimhashDocuments()).toEqual([]);

    const nextRun = repo.startRun({ topic_id: first.topic.id, node_id: first.node.id });
    const retry = repo.recordRawDocument({ run_id: nextRun.id, node_id: first.node.id, canonical_url });
    expect(retry.isDuplicate).toBe(false);
    expect(retry.document.id).toBe(source.document.id);
    expect(repo.recordRawDocument({ run_id: nextRun.id, node_id: first.node.id, canonical_url }).isDuplicate).toBe(true);
    repo.updateRawAttempt(retry.attempt.id, { funnel_status: "PASSED", simhash });
    expect(repo.listRawAttempts(first.run.id)).toEqual([originalAudit, mirror.attempt]);
    expect(repo.findRawDocument(canonical_url)).toMatchObject({ funnel_status: "PROCESSING_FAILED", run_id: first.run.id });
    expect(repo.listSimhashDocuments()).toEqual([{
      id: source.document.id, attempt_id: retry.attempt.id, canonical_url, simhash,
    }]);
  });

  it("round-trips knowledge and claim JSON and adds related URLs idempotently", () => {
    const repo = new Repository(connect());
    const { topic, node, run } = seed(repo);
    const canonical_url = "https://example.test/source";
    const { document } = repo.recordRawDocument({ run_id: run.id, node_id: node.id, canonical_url });
    const input = {
      id: "item-1", topic_id: topic.id, node_id: node.id, raw_doc_id: document.id, source_url: canonical_url,
      envelope, embedding: { identity: "provider:model", vector: [0.2, -0.9, 0] },
    };
    expect(() => repo.transaction(() => {
      repo.insertKnowledgeItem(input);
      throw new Error("rollback");
    })).toThrow("rollback");
    expect(repo.getKnowledgeItem(input.id)).toBeUndefined();
    expect(repo.listCandidateClaims(run.id)).toEqual([]);

    const item = repo.insertKnowledgeItem(input);
    expect(item).toMatchObject({ ...envelope, embedding: input.embedding, related_urls: [], user_rating: "unrated" });
    expect(repo.listEmbeddedItems(topic.id, input.embedding.identity)).toEqual([item]);
    expect(repo.listEmbeddedItems(topic.id, "other-model")).toEqual([]);
    const related = "https://example.test/related";
    expect(repo.addRelatedUrl(item.id, canonical_url)).toBe(false);
    expect(repo.addRelatedUrl(item.id, related)).toBe(true);
    expect(repo.addRelatedUrl(item.id, related)).toBe(false);
    expect(repo.getKnowledgeItem(item.id)?.related_urls).toEqual([related]);

    expect(repo.listConfirmedClaims(node.id)).toEqual([]);
    expect(repo.confirmClaimsForItems([item.id, item.id])).toBe(2);
    expect(repo.confirmClaimsForItems([item.id])).toBe(0);
    expect(repo.listCandidateClaims(run.id)).toEqual([]);
    expect(repo.listConfirmedClaims(node.id, 1)).toEqual([expect.objectContaining({ confirmed_by_user: true })]);
    for (let index = 0; index < 15; index++) {
      const url = `${canonical_url}/${index}`;
      const raw = repo.recordRawDocument({ run_id: run.id, node_id: node.id, canonical_url: url });
      const extra = repo.insertKnowledgeItem({
        topic_id: topic.id, node_id: node.id, raw_doc_id: raw.document.id, source_url: url,
        envelope: { ...envelope, candidate_claims: [`Claim ${index}-1`, `Claim ${index}-2`] },
      });
      repo.confirmClaimsForItems([extra.id]);
    }
    expect(repo.listConfirmedClaims(node.id, 100)).toHaveLength(30);
  });

  it("persists frontier history and extraction errors with the associated attempt", () => {
    const repo = new Repository(connect());
    const { node, run } = seed(repo);
    const frontier = {
      node_id: node.id, run_id: run.id, query_text: "RRF 基准", query_hash: "abc", intent_type: "TUTORIAL" as const,
      adapter_name: "search", results_fetched: 12, results_passed: 2,
    };
    const first = repo.addSearchFrontier({ ...frontier, executed_at: "2026-01-02T00:00:00.000Z" });
    const second = repo.addSearchFrontier({ ...frontier, query_hash: "def", executed_at: "2026-01-03T00:00:00.000Z" });
    expect(repo.listSearchFrontiers(node.id)).toEqual([second, first]);

    const { document, attempt } = repo.recordRawDocument({
      run_id: run.id, node_id: node.id, canonical_url: "https://example.test/unstructured",
    });
    const failure = repo.transaction(() => {
      repo.updateRawAttempt(attempt.id, { funnel_status: "EXTRACTION_FAILED", reject_reason: "Invalid output" });
      return repo.addDeadLetter({
        run_id: run.id, raw_doc_id: document.id, raw_attempt_id: attempt.id,
        stage: "extraction", error: "Invalid output", response_text: "{broken", attempts: 2,
      });
    });
    expect(repo.listDeadLetters(run.id)).toEqual([failure]);
    expect(repo.getRawAttempt(attempt.id)?.funnel_status).toBe("EXTRACTION_FAILED");
  });
});
