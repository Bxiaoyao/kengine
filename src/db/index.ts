import { randomUUID } from 'node:crypto';
import { mkdirSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import Database from 'better-sqlite3';
import type { DomainType, KnowledgeEnvelope, NodeStatus, UserRating } from '../schemas/index.js';
import { migrateDiscovery } from './migrate-discovery.js';
import { migrateExplore } from './migrate-explore.js';
import { migrateDiscoveryP2 } from './migrate-p2.js';
import { migrateFollowup } from './migrate-followup.js';
import { TrackRepository } from './track-repo.js';
import { migrateDiscoveryP1 } from './migrate-p1.js';
import { DiscoveryRepository } from './discovery-repo.js';
import { migrateLearningJournal, migratePhase2 } from './migrate-phase2.js';
import { migrateTopicManagement } from './migrate-topics.js';
import { canCompleteNode } from './roadmap.js';
import { schemaV1, schemaV2, schemaV3, schemaV4 } from './schema.js';
import type {
  ApiCallTelemetry,
  ClaimSelection,
  CurriculumNode,
  CurriculumNodeInput,
  CurriculumPreview,
  DeadLetter,
  DeadLetterInput,
  FactAnchor,
  KnowledgeItem,
  KnowledgeItemFields,
  KnowledgeItemFilter,
  KnowledgeItemInput,
  KnownClaim,
  LearningEntry,
  LearningRoadmap,
  ManagedTopic,
  MapNode,
  MapNodePatch,
  MapNodePosition,
  MapNoteInput,
  PipelineRun,
  RawDocument,
  RawDocumentAttempt,
  RawDocumentFields,
  RawDocumentInput,
  RecordedRawDocument,
  RunInput,
  RunTotals,
  SearchFrontier,
  SearchFrontierInput,
  SimhashDocument,
  StudyCitation,
  StudyMessage,
  StudyScope,
  Topic,
  TopicInput,
  TopicMap,
  TopicPatch,
  UserHighlight,
  UserHighlightInput,
} from './types.js';

export type * from './types.js';

const migrations = [schemaV1, schemaV2, schemaV3, schemaV4, migratePhase2, migrateLearningJournal, migrateTopicManagement, migrateDiscovery, migrateDiscoveryP1, migrateExplore, migrateDiscoveryP2, migrateFollowup];

export function openDatabase(filename: string): Database.Database {
  if (!filename) throw new Error('A database filename is required');
  const location = filename === ':memory:' ? filename : resolve(filename);
  if (location !== ':memory:') mkdirSync(dirname(location), { recursive: true });

  const db = new Database(location);
  try {
    db.pragma('foreign_keys = ON');
    if (location !== ':memory:') db.pragma('journal_mode = WAL');

    db.transaction(() => {
      const version = db.pragma('user_version', { simple: true });
      if (typeof version !== 'number' || version < 0 || version > migrations.length) {
        throw new Error(`Unsupported database schema version: ${String(version)}`);
      }
      for (const migration of migrations.slice(version)) {
        if (typeof migration === 'string') db.exec(migration);
        else migration(db);
      }
      db.pragma(`user_version = ${migrations.length}`);
    }).immediate();
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export function readCurriculumState(filename: string, idOrName: string): {
  domainType: DomainType;
  hasNodes: boolean;
} | undefined {
  if (!filename || filename === ':memory:') return undefined;
  const location = resolve(filename);
  if (statSync(location, { throwIfNoEntry: false }) === undefined) return undefined;

  const db = new Database(location, { readonly: true, fileMustExist: true });
  try {
    return db.transaction(() => {
      const hasTopics = db.prepare(`SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'topics'`).get();
      if (!hasTopics) return undefined;
      const topic = db.prepare<{ value: string }, Pick<Topic, 'id' | 'domain_type'>>(`
        SELECT id, domain_type FROM topics WHERE id = @value OR name = @value ORDER BY id = @value DESC LIMIT 1
      `).get({ value: idOrName });
      if (!topic) return undefined;

      const columns = db.prepare<[], { name: string }>(`SELECT name FROM pragma_table_info('curriculum_nodes')`).all();
      const activeOnly = columns.some(({ name }) => name === 'archived_at') ? 'AND archived_at IS NULL' : '';
      const curriculumOnly = columns.some(({ name }) => name === 'node_kind') ? "AND node_kind = 'CURRICULUM'" : '';
      const hasNodes = columns.length > 0 && db.prepare<[string]>(`
        SELECT 1 FROM curriculum_nodes WHERE topic_id = ? ${activeOnly} ${curriculumOnly} LIMIT 1
      `).get(topic.id) !== undefined;
      return { domainType: topic.domain_type, hasNodes };
    })();
  } finally {
    db.close();
  }
}

type NodeRow = Omit<CurriculumNode, 'prerequisite_ids' | 'search_hints'> & {
  prerequisite_ids: string;
  search_hints: string;
};

type MapNodeRow = NodeRow & Pick<MapNode, 'pos_x' | 'pos_y' | 'node_kind'>;

type RunRow = Omit<PipelineRun, 'api_calls' | 'stage_timings_ms' | 'notices'> & {
  api_calls_json: string;
  stage_timings_json: string;
  notices_json: string;
};

type AttemptRow = Omit<RawDocumentAttempt, 'is_original' | 'is_duplicate'> & {
  is_original: 0 | 1;
  is_duplicate: 0 | 1;
};

type ItemRow = Omit<KnowledgeItemFields, 'related_urls' | 'embedding' | 'is_read' | 'read_at'> & {
  item_type: KnowledgeEnvelope['item_type'];
  title: string;
  one_line_summary: string;
  knowledge_delta: string;
  related_urls: string;
  candidate_claims_json: string;
  evidence_quotes_json: string;
  scores_json: string;
  payload_json: string;
  embedding_json: string | null;
  embedding_identity: string | null;
  is_read: 0 | 1;
  read_at: string | null;
  annotations_json: string;
  interactive_exhibit_json: string | null;
  quiz_json: string | null;
};

type ClaimRow = Omit<KnownClaim, 'confirmed_by_user'> & { confirmed_by_user: 0 | 1 };
type StudyMessageRow = Omit<StudyMessage, 'source_item_ids' | 'citations'> & {
  source_item_ids_json: string;
  citations_json: string;
};
type TopicRevision = ManagedTopic & { curriculum_revision: number };
type CurriculumDraft = Omit<CurriculumPreview, 'id' | 'created_at'>;
type PreviewRow = Pick<CurriculumPreview, 'id' | 'created_at'> & { base_revision: number; draft_json: string };

const rawAttemptsQuery = `
  SELECT attempt.*, document.canonical_url
  FROM raw_document_attempts AS attempt
  JOIN raw_documents AS document ON document.id = attempt.raw_doc_id
`;

const knowledgeItemsQuery = `
  SELECT item.*, (
    SELECT json_group_array(claim_text) FROM (
      SELECT claim_text FROM known_claims WHERE source_item_id = item.id ORDER BY rowid
    )
  ) AS candidate_claims_json
  FROM knowledge_items AS item
`;

const retryableStatuses = new Set<RawDocumentFields['funnel_status']>([
  'FETCH_FAILED',
  'PROCESSING_FAILED',
  'EXTRACTION_FAILED',
]);

const curriculumNodeColumns = `
  id, topic_id, code, stage, title, deliverable, prerequisite_ids, search_hints, status, order_index
`;
const mapNodeColumns = `${curriculumNodeColumns}, pos_x, pos_y, node_kind`;
const mapStages = ['L1', 'L2', 'L3', 'L4'] as const;
const mapColumnSpacing = 248;
const mapRowSpacing = 136;
const mapMargin = 32;

const topicColumns = 'id, name, domain_type, user_background, created_at, pinned_at, archived_at';

function parseJson<T>(value: string): T {
  return JSON.parse(value) as T;
}

function requireRow<T>(row: T | undefined, error: string): T {
  if (row === undefined) throw new Error(error);
  return row;
}

function toNode(row: NodeRow): CurriculumNode {
  return {
    ...row,
    prerequisite_ids: parseJson<string[]>(row.prerequisite_ids),
    search_hints: parseJson<string[]>(row.search_hints),
  };
}

function toMapNode({ pos_x, pos_y, node_kind, ...row }: MapNodeRow): MapNode {
  const node: MapNode = { ...toNode(row), pos_x, pos_y, node_kind };
  return node.node_kind === 'NOTE' ? { ...node, note_text: node.deliverable } : node;
}

function toRun({ api_calls_json, stage_timings_json, notices_json, ...row }: RunRow): PipelineRun {
  return {
    ...row,
    api_calls: parseJson<ApiCallTelemetry[]>(api_calls_json),
    stage_timings_ms: parseJson<Record<string, number>>(stage_timings_json),
    notices: parseJson<string[]>(notices_json),
  };
}

function toAttempt(row: AttemptRow): RawDocumentAttempt {
  return { ...row, is_original: row.is_original === 1, is_duplicate: row.is_duplicate === 1 };
}

function toItem(row: ItemRow): KnowledgeItem {
  const {
    candidate_claims_json,
    evidence_quotes_json,
    scores_json,
    payload_json,
    embedding_json,
    embedding_identity,
    related_urls,
    is_read,
    annotations_json,
    interactive_exhibit_json,
    quiz_json,
    ...fields
  } = row;

  // The payload and its discriminant are persisted together from a typed envelope.
  return {
    ...fields,
    related_urls: parseJson<string[]>(related_urls),
    candidate_claims: parseJson<string[]>(candidate_claims_json),
    evidence_quotes: parseJson<string[]>(evidence_quotes_json),
    scores: parseJson<KnowledgeEnvelope['scores']>(scores_json),
    payload: parseJson<KnowledgeEnvelope['payload']>(payload_json),
    is_read: is_read === 1,
    annotations: parseJson<NonNullable<KnowledgeEnvelope['annotations']>>(annotations_json),
    interactive_exhibit: interactive_exhibit_json ? parseJson<KnowledgeEnvelope['interactive_exhibit']>(interactive_exhibit_json) : null,
    quiz: quiz_json ? parseJson<KnowledgeEnvelope['quiz']>(quiz_json) : null,
    embedding: embedding_identity !== null && embedding_json !== null
      ? { identity: embedding_identity, vector: parseJson<number[]>(embedding_json) }
      : null,
  } as KnowledgeItem;
}

function toClaim(row: ClaimRow): KnownClaim {
  return { ...row, confirmed_by_user: row.confirmed_by_user === 1 };
}

function toStudyMessage({ source_item_ids_json, citations_json, ...row }: StudyMessageRow): StudyMessage {
  return { ...row, source_item_ids: parseJson<string[]>(source_item_ids_json), citations: parseJson<StudyCitation[]>(citations_json) };
}

function toCurriculumPreview({ id, created_at, draft_json }: PreviewRow): CurriculumPreview {
  return { id, created_at, ...parseJson<CurriculumDraft>(draft_json) };
}

export { RepositoryConflictError, RepositoryInputError } from './errors.js';
import { RepositoryConflictError, RepositoryInputError } from './errors.js';

function validatePosition({ pos_x, pos_y }: MapNodePosition): void {
  if ([pos_x, pos_y].some((value) => value !== undefined && !Number.isFinite(value))) {
    throw new RepositoryInputError('节点坐标必须是有限数值');
  }
}

export class Repository {
  readonly discoveries: DiscoveryRepository;
  readonly tracks: TrackRepository;
  constructor(private readonly db: Database.Database) {
    this.discoveries = new DiscoveryRepository(db);
    this.tracks = new TrackRepository(db);
  }

  transaction<T>(operation: () => T): T {
    return this.db.transaction(operation).immediate();
  }

  createTopicWithNodes(input: TopicInput, nodes: readonly CurriculumNodeInput[]): ManagedTopic {
    return this.transaction(() => {
      const topic = this.db.prepare<{
        id: string;
        name: string;
        domain_type: Topic['domain_type'];
        user_background: string | null;
      }, ManagedTopic>(`
        INSERT INTO topics (id, name, domain_type, user_background)
        VALUES (@id, @name, @domain_type, @user_background)
        RETURNING ${topicColumns}
      `).get({ ...input, id: input.id ?? randomUUID(), user_background: input.user_background ?? null });
      const created = requireRow(topic, 'Topic insert did not return a row');
      this.writeCurriculumNodes(created.id, nodes, false);
      return created;
    });
  }

  replaceCurriculum(topicId: string, nodes: readonly CurriculumNodeInput[], options: {
    anchors?: readonly FactAnchor[];
    background?: string;
    preserveMastered?: boolean;
  } = {}): CurriculumNode[] {
    if (new Set(nodes.map(({ code }) => code)).size !== nodes.length) throw new Error('Curriculum node codes must be unique');
    return this.transaction(() => {
      const existing = this.getTopicRevision(topicId);
      const topic = requireRow(existing, `Unknown topic: ${topicId}`);
      this.db.prepare<[string | null, string | null, string]>(`
        UPDATE topics SET user_background = ?, anchors_json = COALESCE(?, anchors_json),
          curriculum_revision = curriculum_revision + 1 WHERE id = ?
      `).run(options.background ?? topic.user_background, options.anchors ? JSON.stringify(options.anchors) : null, topicId);
      this.db.prepare<[string]>(`
        UPDATE curriculum_nodes SET archived_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        WHERE topic_id = ? AND archived_at IS NULL AND node_kind = 'CURRICULUM'
      `).run(topicId);
      this.writeCurriculumNodes(topicId, nodes, true, options.preserveMastered ?? false);
      return this.listNodes(topicId);
    });
  }

  private writeCurriculumNodes(
    topicId: string,
    nodes: readonly CurriculumNodeInput[],
    replace: boolean,
    preserveMastered = false,
  ): void {
    const upsert = replace ? `
      ON CONFLICT(topic_id, code) DO UPDATE SET
        stage = excluded.stage, title = excluded.title, deliverable = excluded.deliverable,
        prerequisite_ids = excluded.prerequisite_ids, search_hints = excluded.search_hints,
        status = CASE WHEN @preserve_mastered = 1 AND curriculum_nodes.status = 'mastered'
          THEN 'mastered' ELSE excluded.status END,
        order_index = excluded.order_index, archived_at = NULL
    ` : '';
    const insert = this.db.prepare(`
      INSERT INTO curriculum_nodes (${curriculumNodeColumns}) VALUES (
        @id, @topic_id, @code, @stage, @title, @deliverable, @prerequisite_ids, @search_hints, @status, @order_index
      ) ${upsert}
    `);
    for (const [index, node] of nodes.entries()) {
      insert.run({
        ...node,
        id: `${topicId}/${node.code}`,
        topic_id: topicId,
        prerequisite_ids: JSON.stringify(node.prerequisite_ids ?? []),
        search_hints: JSON.stringify(node.search_hints ?? []),
        status: node.status ?? 'active',
        order_index: node.order_index ?? index,
        preserve_mastered: preserveMastered ? 1 : 0,
      });
    }
  }

  getTopic(idOrName: string): ManagedTopic | undefined {
    return this.db.prepare<{ value: string }, ManagedTopic>(`
      SELECT ${topicColumns} FROM topics WHERE id = @value OR name = @value ORDER BY id = @value DESC LIMIT 1
    `).get({ value: idOrName });
  }

  listTopics(includeArchived = false): ManagedTopic[] {
    return this.db.prepare<[number], ManagedTopic>(`
      SELECT ${topicColumns} FROM topics WHERE ? = 1 OR archived_at IS NULL
      ORDER BY archived_at IS NOT NULL, pinned_at DESC, created_at DESC, id
    `).all(Number(includeArchived));
  }

  updateTopic(topicId: string, patch: TopicPatch): ManagedTopic | undefined {
    return this.transaction(() => {
      const topic = this.getTopic(topicId);
      if (topic?.id !== topicId) return undefined;
      const name = patch.name ?? topic.name;
      if (name !== topic.name && this.db.prepare<{ name: string; topicId: string }>(`
        SELECT 1 FROM topics WHERE id != @topicId AND (name = @name OR id = @name)
      `).get({ name, topicId })) {
        throw new RepositoryConflictError('该主题名称已被使用');
      }
      const background = patch.background === undefined ? topic.user_background : patch.background;
      const now = new Date().toISOString();
      const pinnedAt = patch.pinned === undefined ? topic.pinned_at : patch.pinned ? topic.pinned_at ?? now : null;
      const archivedAt = patch.archived === undefined ? topic.archived_at : patch.archived ? topic.archived_at ?? now : null;
      const invalidatePreview = Number(name !== topic.name || background !== topic.user_background || archivedAt !== topic.archived_at);
      return this.db.prepare<[string, string | null, string | null, string | null, number, string], ManagedTopic>(`
        UPDATE topics SET name = ?, user_background = ?, pinned_at = ?, archived_at = ?,
          curriculum_revision = curriculum_revision + ? WHERE id = ? RETURNING ${topicColumns}
      `).get(name, background, pinnedAt, archivedAt, invalidatePreview, topicId);
    });
  }

  private getTopicRevision(topicId: string): TopicRevision | undefined {
    return this.db.prepare<[string], TopicRevision>(`
      SELECT ${topicColumns}, curriculum_revision FROM topics WHERE id = ?
    `).get(topicId);
  }

  getCurriculumBasis(topicId: string) {
    return this.transaction(() => {
      const current = this.getTopicRevision(topicId);
      if (!current) return undefined;
      const { curriculum_revision: revision, ...topic } = current;
      const reservedCodes = this.db.prepare<[string], string>(`
        SELECT code FROM curriculum_nodes WHERE topic_id = ? AND archived_at IS NOT NULL AND node_kind = 'CURRICULUM'
        ORDER BY code
      `).pluck().all(topicId);
      return { topic, revision, nodes: this.listNodes(topicId), reservedCodes };
    });
  }

  private getCurriculumPreviewRow(topicId: string): PreviewRow | undefined {
    return this.db.prepare<[string], PreviewRow>(`
      SELECT id, created_at, base_revision, draft_json FROM curriculum_previews WHERE topic_id = ?
    `).get(topicId);
  }

  getCurriculumPreview(topicId: string): CurriculumPreview | undefined {
    return this.transaction(() => {
      const topic = this.getTopicRevision(topicId);
      const row = this.getCurriculumPreviewRow(topicId);
      if (!topic || topic.archived_at !== null || !row || row.base_revision !== topic.curriculum_revision) return undefined;
      return toCurriculumPreview(row);
    });
  }

  saveCurriculumPreview(topicId: string, revision: number, draft: CurriculumDraft): CurriculumPreview {
    return this.transaction(() => {
      const topic = this.getTopicRevision(topicId);
      if (!topic || topic.archived_at !== null || topic.curriculum_revision !== revision) {
        throw new RepositoryConflictError('主题或路线已更新，请重新生成预览');
      }
      const row = this.db.prepare<[string, string, number, string], PreviewRow>(`
        INSERT INTO curriculum_previews (topic_id, id, base_revision, draft_json) VALUES (?, ?, ?, ?)
        ON CONFLICT(topic_id) DO UPDATE SET id = excluded.id, base_revision = excluded.base_revision,
          draft_json = excluded.draft_json, created_at = excluded.created_at
        RETURNING id, created_at, base_revision, draft_json
      `).get(topicId, randomUUID(), revision, JSON.stringify(draft));
      return toCurriculumPreview(requireRow(row, 'Curriculum preview insert did not return a row'));
    });
  }

  applyCurriculumPreview(topicId: string, previewId: string): { topic: ManagedTopic; nodes: CurriculumNode[] } | undefined {
    return this.transaction(() => {
      const row = this.getCurriculumPreviewRow(topicId);
      if (row?.id !== previewId) return undefined;
      const current = this.getTopicRevision(topicId);
      if (!current || current.archived_at !== null || row.base_revision !== current.curriculum_revision) {
        throw new RepositoryConflictError('主题或路线已更新，请重新生成预览');
      }
      const { nodes, anchors } = toCurriculumPreview(row);
      const statuses = new Map(this.listNodes(topicId).map(({ code, status }) => [code, status]));
      const updated = this.replaceCurriculum(topicId, nodes.map((node) => ({
        ...node, status: statuses.get(node.code) ?? node.status,
      })), { anchors });
      this.db.prepare<[string]>('DELETE FROM curriculum_previews WHERE topic_id = ?').run(topicId);
      return { topic: requireRow(this.getTopic(topicId), `Unknown topic: ${topicId}`), nodes: updated };
    });
  }

  private hasTopic(topicId: string): boolean {
    return this.db.prepare<[string]>('SELECT 1 FROM topics WHERE id = ?').get(topicId) !== undefined;
  }

  listFactAnchors(topicId: string): FactAnchor[] {
    const row = this.db.prepare<[string], { anchors_json: string }>('SELECT anchors_json FROM topics WHERE id = ?')
      .get(topicId);
    return row ? parseJson<FactAnchor[]>(row.anchors_json) : [];
  }

  listNodes(topicId: string): CurriculumNode[] {
    return this.db.prepare<[string], NodeRow>(`
      SELECT ${curriculumNodeColumns} FROM curriculum_nodes
      WHERE topic_id = ? AND archived_at IS NULL AND node_kind = 'CURRICULUM' ORDER BY order_index, code
    `).all(topicId).map(toNode);
  }

  getNode(topicId: string, idOrCode: string): CurriculumNode | undefined {
    const row = this.db.prepare<{ topicId: string; value: string }, NodeRow>(`
      SELECT ${curriculumNodeColumns} FROM curriculum_nodes
      WHERE topic_id = @topicId AND archived_at IS NULL AND node_kind = 'CURRICULUM' AND (code = @value OR id = @value)
      ORDER BY id = @value DESC LIMIT 1
    `).get({ topicId, value: idOrCode });
    return row && toNode(row);
  }

  setNodeStatus(topicId: string, idOrCode: string, status: NodeStatus): CurriculumNode | undefined {
    const row = this.db.prepare<{
      topicId: string;
      value: string;
      status: NodeStatus;
    }, NodeRow>(`
      UPDATE curriculum_nodes SET status = @status
      WHERE id = (
        SELECT id FROM curriculum_nodes
        WHERE topic_id = @topicId AND archived_at IS NULL AND node_kind = 'CURRICULUM' AND (code = @value OR id = @value)
        ORDER BY id = @value DESC LIMIT 1
      ) RETURNING ${curriculumNodeColumns}
    `).get({ topicId, value: idOrCode, status });
    return row && toNode(row);
  }

  getLearningRoadmap(topicId: string): LearningRoadmap | undefined {
    return this.db.transaction(() => {
      const topic = this.getTopic(topicId);
      if (topic?.id !== topicId) return undefined;
      const nodes = this.listNodes(topicId);
      const itemRows = this.db.prepare<[string], Omit<LearningRoadmap['items'][number], 'is_read'> & { is_read: 0 | 1 }>(`
        SELECT item.id, item.node_id, item.title, item.item_type, item.is_read, item.read_at
        FROM knowledge_items AS item JOIN curriculum_nodes AS node ON node.id = item.node_id
        WHERE item.topic_id = ? AND node.archived_at IS NULL AND node.node_kind = 'CURRICULUM'
        ORDER BY item.created_at DESC, item.id
      `).all(topicId);
      const entries = this.db.prepare<[string], LearningEntry>(`
        SELECT entry.id, entry.node_id, entry.kind, entry.text, entry.created_at
        FROM learning_entries AS entry JOIN curriculum_nodes AS node ON node.id = entry.node_id
        WHERE entry.topic_id = ? AND node.archived_at IS NULL AND node.node_kind = 'CURRICULUM'
        ORDER BY entry.created_at DESC, entry.rowid DESC
      `).all(topicId);
      const archivedEntries = this.db.prepare<[string], LearningRoadmap['archived_entries'][number]>(`
        SELECT entry.id, entry.node_id, entry.kind, entry.text, entry.created_at,
          node.title AS node_title, node.code AS node_code
        FROM learning_entries AS entry JOIN curriculum_nodes AS node ON node.id = entry.node_id
        WHERE entry.topic_id = ? AND node.archived_at IS NOT NULL AND node.node_kind = 'CURRICULUM'
        ORDER BY entry.created_at DESC, entry.rowid DESC
      `).all(topicId);
      return { topic, nodes, anchors: this.listFactAnchors(topicId),
        items: itemRows.map((item) => ({ ...item, is_read: item.is_read === 1 })), entries, archived_entries: archivedEntries };
    })();
  }

  private insertLearningEntry(node: CurriculumNode, kind: LearningEntry['kind'], text: string): LearningEntry {
    const row = this.db.prepare<[string, string, string, LearningEntry['kind'], string], LearningEntry>(`
      INSERT INTO learning_entries (id, topic_id, node_id, kind, text) VALUES (?, ?, ?, ?, ?)
      RETURNING id, node_id, kind, text, created_at
    `).get(randomUUID(), node.topic_id, node.id, kind, text);
    return requireRow(row, 'Learning journal insert did not return a row');
  }

  addLearningNote(topicId: string, nodeId: string, text: string): LearningEntry | undefined {
    return this.transaction(() => {
      const node = this.getNode(topicId, nodeId);
      if (node?.id !== nodeId) return undefined;
      const content = text.trim();
      if (!content || content.length > 12_000) throw new RepositoryInputError('学习笔记需包含 1 至 12000 个字符');
      return this.insertLearningEntry(node, 'note', content);
    });
  }

  setLearningCompleted(topicId: string, nodeId: string, completed: boolean, deliverable = ''): CurriculumNode | undefined {
    return this.transaction(() => {
      const node = this.getNode(topicId, nodeId);
      if (node?.id !== nodeId) return undefined;
      if ((node.status === 'mastered') === completed) return node;
      if (completed && !canCompleteNode(node, this.listNodes(topicId))) {
        throw new RepositoryConflictError('当前节点处于锁定状态或还有前置节点未完成');
      }
      const summary = completed ? deliverable.trim() : '';
      if (summary.length > 12_000) throw new RepositoryInputError('交付物说明不能超过 12000 个字符');
      const updated = this.setNodeStatus(topicId, nodeId, completed ? 'mastered' : 'active');
      this.insertLearningEntry(node, completed ? 'completed' : 'reopened', summary);
      return requireRow(updated, 'Learning node status update did not return a row');
    });
  }

  getNodeById(nodeId: string): MapNode | undefined {
    const row = this.db.prepare<[string], MapNodeRow>(`
      SELECT ${mapNodeColumns} FROM curriculum_nodes WHERE id = ? AND archived_at IS NULL
    `).get(nodeId);
    return row && toMapNode(row);
  }

  getTopicMap(topicId: string): TopicMap | undefined {
    return this.transaction(() => {
      if (!this.hasTopic(topicId)) return undefined;
      const rows = this.db.prepare<[string], MapNodeRow>(`
        SELECT ${mapNodeColumns} FROM curriculum_nodes WHERE topic_id = ? AND archived_at IS NULL
        ORDER BY stage, order_index, code
      `).all(topicId);
      const used: { x: number; y: number }[] = rows.flatMap(({ pos_x, pos_y }) =>
        pos_x === null || pos_y === null ? [] : [{ x: pos_x, y: pos_y }]);
      const setPosition = this.db.prepare<[number, number, string]>('UPDATE curriculum_nodes SET pos_x = ?, pos_y = ? WHERE id = ?');
      const stageRows = new Map<CurriculumNode['stage'], number>();
      const nodes = rows.map((row): MapNode => {
        const rowIndex = stageRows.get(row.stage) ?? 0;
        stageRows.set(row.stage, rowIndex + 1);
        if (row.pos_x !== null && row.pos_y !== null) return toMapNode(row);
        let x = row.pos_x ?? mapMargin + mapStages.indexOf(row.stage) * mapColumnSpacing;
        let y = row.pos_y ?? mapMargin + rowIndex * mapRowSpacing;
        while (used.some((point) => Math.abs(point.x - x) < mapColumnSpacing && Math.abs(point.y - y) < mapRowSpacing)) {
          if (row.pos_y === null) y += mapRowSpacing;
          else x += mapColumnSpacing;
        }
        used.push({ x, y });
        setPosition.run(x, y, row.id);
        return toMapNode({ ...row, pos_x: x, pos_y: y });
      });
      const byReference = new Map<string, string>();
      for (const node of nodes) {
        if (node.node_kind === 'NOTE') continue;
        byReference.set(node.id, node.id);
        byReference.set(node.code, node.id);
      }
      const edges = nodes.flatMap((node) => node.prerequisite_ids.flatMap((reference) => {
        const from = byReference.get(reference);
        return from ? [{ from, to: node.id }] : [];
      }));
      const itemRows = this.db.prepare<[string], Omit<TopicMap['items'][number], 'is_read'> & { is_read: 0 | 1 }>(`
        SELECT item.id, item.node_id, item.title, item.item_type, item.is_read
        FROM knowledge_items AS item JOIN curriculum_nodes AS node ON node.id = item.node_id
        WHERE item.topic_id = ? AND node.archived_at IS NULL AND node.node_kind = 'CURRICULUM'
        ORDER BY item.created_at DESC, item.id
      `).all(topicId);
      return { nodes, edges, items: itemRows.map((item) => ({ ...item, is_read: item.is_read === 1 })) };
    });
  }

  updateMapNode(nodeId: string, patch: MapNodePatch): MapNode | undefined {
    return this.transaction(() => {
      const node = this.getNodeById(nodeId);
      if (!node) return undefined;
      validatePosition(patch);
      if (node.node_kind !== 'NOTE' && (patch.title !== undefined || patch.note_text !== undefined)) {
        throw new RepositoryInputError('仅个人便签可以修改标题或文案');
      }
      const title = patch.title === undefined ? node.title : patch.title.trim();
      if (!title) throw new RepositoryInputError('节点标题不能为空');
      const row = this.db.prepare<[NodeStatus, number | null, number | null, string, string, string], MapNodeRow>(`
        UPDATE curriculum_nodes SET status = ?, pos_x = ?, pos_y = ?, title = ?, deliverable = ?
        WHERE id = ? RETURNING ${mapNodeColumns}
      `).get(patch.status ?? node.status, patch.pos_x ?? node.pos_x, patch.pos_y ?? node.pos_y,
        title, patch.note_text ?? node.deliverable, nodeId);
      return toMapNode(requireRow(row, 'Updated map node could not be read'));
    });
  }

  createNote(topicId: string, input: MapNoteInput): MapNode | undefined {
    return this.transaction(() => {
      if (!this.hasTopic(topicId)) return undefined;
      validatePosition(input);
      const title = input.title.trim();
      if (!title) throw new RepositoryInputError('便签标题不能为空');
      const id = randomUUID();
      const row = this.db.prepare<[string, string, string, CurriculumNode['stage'], string, string, number | null, number | null, string], MapNodeRow>(`
        INSERT INTO curriculum_nodes (id, topic_id, code, stage, title, deliverable, pos_x, pos_y, node_kind, order_index)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'NOTE', (
          SELECT COALESCE(MAX(order_index), -1) + 1 FROM curriculum_nodes WHERE topic_id = ?
        )) RETURNING ${mapNodeColumns}
      `).get(id, topicId, `NOTE-${id}`, input.stage ?? 'L1', title, input.note_text ?? '',
        input.pos_x ?? null, input.pos_y ?? null, topicId);
      return toMapNode(requireRow(row, 'New map note could not be read'));
    });
  }

  deleteNote(nodeId: string): boolean {
    return this.transaction(() => {
      const node = this.getNodeById(nodeId);
      if (!node) return false;
      if (node.node_kind !== 'NOTE') throw new RepositoryInputError('仅个人便签可以删除');
      return this.db.prepare<[string]>("DELETE FROM curriculum_nodes WHERE id = ? AND node_kind = 'NOTE'").run(nodeId).changes === 1;
    });
  }

  startRun(input: RunInput, notices: readonly string[] = []): PipelineRun {
    const row = this.db.prepare<[string, string, string | null, string], RunRow>(`
      INSERT INTO pipeline_runs (id, topic_id, node_id, notices_json) VALUES (?, ?, ?, ?) RETURNING *
    `).get(input.id ?? randomUUID(), input.topic_id, input.node_id ?? null, JSON.stringify(notices));
    return toRun(requireRow(row, 'Pipeline run insert did not return a row'));
  }

  finishRun(runId: string, totals: RunTotals): PipelineRun {
    const row = this.db.prepare(`
      UPDATE pipeline_runs SET
        total_fetched = @total_fetched, total_passed = @total_passed, search_api_calls = @search_api_calls,
        prompt_tokens = @prompt_tokens, completion_tokens = @completion_tokens,
        estimated_cost_cny = @estimated_cost_cny, duration_ms = @duration_ms,
        api_calls_json = @api_calls_json, stage_timings_json = @stage_timings_json, notices_json = @notices_json,
        finished_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      WHERE id = @runId AND finished_at IS NULL RETURNING *
    `).get({
      ...totals,
      runId,
      api_calls_json: JSON.stringify(totals.api_calls ?? []),
      stage_timings_json: JSON.stringify(totals.stage_timings_ms ?? {}),
      notices_json: JSON.stringify(totals.notices ?? []),
    }) as RunRow | undefined;
    return row ? toRun(row) : requireRow(this.getRun(runId), `Unknown pipeline run: ${runId}`);
  }

  getRun(runId: string): PipelineRun | undefined {
    const row = this.db.prepare<[string], RunRow>('SELECT * FROM pipeline_runs WHERE id = ?').get(runId);
    return row && toRun(row);
  }

  listTopicRuns(topicId: string): PipelineRun[] {
    return this.db.prepare<[string], RunRow>(`
      SELECT * FROM pipeline_runs WHERE topic_id = ? ORDER BY created_at DESC, rowid DESC
    `).all(topicId).map(toRun);
  }

  recordReportPreparation(runId: string, durationMs: number): PipelineRun {
    if (!Number.isSafeInteger(durationMs) || durationMs < 0) {
      throw new RangeError('Report preparation duration must be a non-negative safe integer');
    }
    return this.transaction(() => {
      const run = requireRow(this.getRun(runId), `Unknown pipeline run: ${runId}`);
      if (run.finished_at === null || run.duration_ms === null) {
        throw new Error(`Pipeline run is not finished: ${runId}`);
      }

      const previous = run.stage_timings_ms.stage5_report ?? 0;
      const baseDuration = run.duration_ms - previous;
      const totalDuration = baseDuration + durationMs;
      if (!Number.isSafeInteger(previous) || previous < 0 || !Number.isSafeInteger(baseDuration)
        || baseDuration < 0 || !Number.isSafeInteger(totalDuration)) {
        throw new RangeError(`Invalid total report duration for pipeline run: ${runId}`);
      }

      const stageTimings = { ...run.stage_timings_ms, stage5_report: durationMs };
      const row = this.db.prepare<[number, string, string], RunRow>(`
        UPDATE pipeline_runs SET duration_ms = ?, stage_timings_json = ? WHERE id = ? RETURNING *
      `).get(totalDuration, JSON.stringify(stageTimings), runId);
      return toRun(requireRow(row, `Unknown pipeline run: ${runId}`));
    });
  }

  findRawDocument(canonicalUrl: string): RawDocument | undefined {
    return this.db.prepare<[string], RawDocument>(`
      SELECT * FROM raw_documents WHERE canonical_url = ?
    `).get(canonicalUrl);
  }

  getRawDocument(rawDocId: string): RawDocument | undefined {
    return this.db.prepare<[string], RawDocument>('SELECT * FROM raw_documents WHERE id = ?').get(rawDocId);
  }

  findLatestRawAttempt(canonicalUrl: string): RawDocumentAttempt | undefined {
    const row = this.db.prepare<[string], AttemptRow>(`
      ${rawAttemptsQuery} WHERE document.canonical_url = ? ORDER BY attempt.id DESC LIMIT 1
    `).get(canonicalUrl);
    return row && toAttempt(row);
  }

  recordRawDocument(input: RawDocumentInput): RecordedRawDocument {
    return this.transaction(() => {
      const fields = {
        simhash: input.simhash ?? null,
        title: input.title ?? null,
        source_adapter: input.source_adapter ?? null,
        published_at: input.published_at ?? null,
        raw_markdown: input.raw_markdown ?? null,
        funnel_status: input.funnel_status ?? null,
        reject_reason: input.reject_reason ?? null,
        folded_into_item_id: input.folded_into_item_id ?? null,
      };
      const existing = this.findRawDocument(input.canonical_url);
      const document = existing ?? requireRow(this.db.prepare(`
        INSERT INTO raw_documents (
          id, run_id, node_id, canonical_url, simhash, title, source_adapter, published_at,
          raw_markdown, funnel_status, reject_reason, folded_into_item_id
        ) VALUES (
          @id, @run_id, @node_id, @canonical_url, @simhash, @title, @source_adapter, @published_at,
          @raw_markdown, @funnel_status, @reject_reason, @folded_into_item_id
        ) RETURNING *
      `).get({ ...input, ...fields, id: input.id ?? randomUUID() }) as RawDocument | undefined,
      'Raw document insert did not return a row');

      // A policy rejection recorded without fetching the body does not establish URL content identity.
      const prefetchRejection = fields.funnel_status === 'REJECT_L0_SPAM' && fields.raw_markdown === null;
      const isDuplicate = !prefetchRejection && existing !== undefined && this.hasCompletedOrPendingAttempt(existing.id);
      const inserted = this.db.prepare(`
        INSERT INTO raw_document_attempts (
          raw_doc_id, run_id, node_id, is_original, is_duplicate, simhash, title, source_adapter,
          published_at, raw_markdown, funnel_status, reject_reason, folded_into_item_id
        ) VALUES (
          @raw_doc_id, @run_id, @node_id, @is_original, @is_duplicate, @simhash, @title, @source_adapter,
          @published_at, @raw_markdown, @funnel_status, @reject_reason, @folded_into_item_id
        )
      `).run({
        ...fields,
        raw_doc_id: document.id,
        run_id: input.run_id,
        node_id: input.node_id,
        is_original: existing === undefined ? 1 : 0,
        is_duplicate: isDuplicate ? 1 : 0,
        funnel_status: isDuplicate ? 'REJECT_L1_DUPLICATE' : fields.funnel_status,
        reject_reason: isDuplicate ? 'Canonical URL has already been recorded' : fields.reject_reason,
      });
      const attempt = requireRow(this.getRawAttempt(Number(inserted.lastInsertRowid)),
        'Raw document attempt insert did not return a row');
      return { document, attempt, isDuplicate };
    });
  }

  private hasCompletedOrPendingAttempt(rawDocId: string): boolean {
    const latest = this.db.prepare<[string], {
      funnel_status: RawDocumentFields['funnel_status'];
      finished_at: string | null;
    }>(`
      SELECT attempt.funnel_status, run.finished_at
      FROM raw_document_attempts AS attempt
      JOIN pipeline_runs AS run ON run.id = attempt.run_id
      WHERE attempt.raw_doc_id = ? AND attempt.is_duplicate = 0
        AND (attempt.funnel_status IS NOT 'REJECT_L0_SPAM' OR attempt.raw_markdown IS NOT NULL)
      ORDER BY attempt.id DESC LIMIT 1
    `).get(rawDocId);
    if (latest === undefined) return false;
    if (latest.funnel_status === null) return latest.finished_at === null;
    return !retryableStatuses.has(latest.funnel_status);
  }

  getRawAttempt(attemptId: number): RawDocumentAttempt | undefined {
    const row = this.db.prepare<[number], AttemptRow>(`
      ${rawAttemptsQuery} WHERE attempt.id = ?
    `).get(attemptId);
    return row && toAttempt(row);
  }

  getRescuableAttempt(rawDocId: string, attemptId?: number): RawDocumentAttempt | undefined {
    const row = this.db.prepare<{ rawDocId: string; attemptId: number | null }, AttemptRow>(`
      ${rawAttemptsQuery}
      WHERE attempt.raw_doc_id = @rawDocId AND attempt.is_duplicate = 0
        AND (@attemptId IS NULL OR attempt.id = @attemptId)
        AND length(trim(attempt.raw_markdown, char(9, 10, 13, 32))) > 0
        AND attempt.funnel_status NOT IN ('PASSED', 'FETCH_FAILED')
      ORDER BY attempt.id DESC LIMIT 1
    `).get({ rawDocId, attemptId: attemptId ?? null });
    return row && toAttempt(row);
  }

  createRescueAttempt(rawDocId: string, runId: string, sourceAttemptId: number): RawDocumentAttempt {
    return this.transaction(() => {
      const source = this.getRescuableAttempt(rawDocId, sourceAttemptId);
      const run = this.getRun(runId);
      if (!source || !run || run.finished_at !== null || run.node_id !== source.node_id) {
        throw new RepositoryInputError('找不到可捞回的原文或运行节点不匹配');
      }
      if (this.getItemForRawDocument(rawDocId)) throw new RepositoryConflictError('原文已有入库卡片');
      const pending = this.db.prepare<[string]>(`
        SELECT 1 FROM raw_document_attempts AS attempt JOIN pipeline_runs AS run ON run.id = attempt.run_id
        WHERE attempt.raw_doc_id = ? AND attempt.is_duplicate = 0 AND attempt.funnel_status IS NULL AND run.finished_at IS NULL
        LIMIT 1
      `).get(rawDocId);
      if (pending) throw new RepositoryConflictError('原文已有正在运行的采集或捞回任务');
      const inserted = this.db.prepare(`
        INSERT INTO raw_document_attempts (raw_doc_id, run_id, node_id, is_original, is_duplicate,
          simhash, title, source_adapter, published_at, raw_markdown)
        VALUES (@raw_doc_id, @run_id, @node_id, 0, 0, @simhash, @title, @source_adapter, @published_at, @raw_markdown)
      `).run({ ...source, run_id: runId });
      return requireRow(this.getRawAttempt(Number(inserted.lastInsertRowid)), 'Rescue attempt insert did not return a row');
    });
  }

  updateRawAttempt(attemptId: number, patch: Partial<RawDocumentFields>): RawDocumentAttempt {
    return this.transaction(() => {
      const current = requireRow(this.getRawAttempt(attemptId), `Unknown raw document attempt: ${attemptId}`);
      const updateFields = `
        simhash = @simhash, title = @title, source_adapter = @source_adapter, published_at = @published_at,
        raw_markdown = @raw_markdown, funnel_status = @funnel_status, reject_reason = @reject_reason,
        folded_into_item_id = @folded_into_item_id
      `;
      const values = { ...current, ...patch };
      this.db.prepare(`UPDATE raw_document_attempts SET ${updateFields} WHERE id = @id`).run(values);
      if (current.is_original) {
        this.db.prepare(`UPDATE raw_documents SET ${updateFields} WHERE id = @raw_doc_id`).run(values);
      }
      return { ...values, id: current.id };
    });
  }

  listRawAttempts(runId: string): RawDocumentAttempt[] {
    return this.db.prepare<[string], AttemptRow>(`
      ${rawAttemptsQuery} WHERE attempt.run_id = ? ORDER BY attempt.id
    `).all(runId).map(toAttempt);
  }

  listSimhashDocuments(): SimhashDocument[] {
    // L1 mirrors were screened only against another attempt, which may have failed downstream.
    return this.db.prepare<[], SimhashDocument>(`
      SELECT document.id, attempt.id AS attempt_id, document.canonical_url, attempt.simhash
      FROM raw_document_attempts AS attempt
      JOIN raw_documents AS document ON document.id = attempt.raw_doc_id
      WHERE attempt.simhash IS NOT NULL AND attempt.is_duplicate = 0
        AND attempt.funnel_status IN ('PASSED', 'REJECT_L2_SIMILAR', 'REJECT_L3_LOW_DELTA', 'EXTRACTION_FAILED')
      ORDER BY attempt.id
    `).all();
  }

  insertKnowledgeItem(input: KnowledgeItemInput, candidateClaims = input.envelope.candidate_claims): KnowledgeItem {
    return this.transaction(() => {
      const id = input.id ?? randomUUID();
      const sourceAttempt = this.db.prepare<{
        rawDocId: string;
        nodeId: string;
        attemptId: number | null;
      }, { id: number }>(`
        SELECT id FROM raw_document_attempts
        WHERE raw_doc_id = @rawDocId AND node_id = @nodeId AND is_duplicate = 0
          AND (@attemptId IS NULL OR id = @attemptId)
        ORDER BY id DESC LIMIT 1
      `).get({ rawDocId: input.raw_doc_id, nodeId: input.node_id, attemptId: input.raw_attempt_id ?? null });
      const attempt = requireRow(sourceAttempt, `Unknown source attempt for raw document: ${input.raw_doc_id}`);
      const { envelope } = input;
      this.db.prepare(`
        INSERT INTO knowledge_items (
          id, topic_id, node_id, raw_doc_id, raw_attempt_id, source_url,
          item_type, title, one_line_summary, knowledge_delta, evidence_quotes_json, scores_json,
          payload_json, embedding_identity, embedding_json, annotations_json, interactive_exhibit_json, quiz_json
        ) VALUES (
          @id, @topic_id, @node_id, @raw_doc_id, @raw_attempt_id, @source_url,
          @item_type, @title, @one_line_summary, @knowledge_delta, @evidence_quotes_json, @scores_json,
          @payload_json, @embedding_identity, @embedding_json, @annotations_json, @interactive_exhibit_json, @quiz_json
        )
      `).run({
        ...input,
        id,
        raw_attempt_id: attempt.id,
        item_type: envelope.item_type,
        title: envelope.title,
        one_line_summary: envelope.one_line_summary,
        knowledge_delta: envelope.knowledge_delta,
        evidence_quotes_json: JSON.stringify(envelope.evidence_quotes),
        scores_json: JSON.stringify(envelope.scores),
        payload_json: JSON.stringify(envelope.payload),
        embedding_identity: input.embedding?.identity ?? null,
        embedding_json: input.embedding ? JSON.stringify(input.embedding.vector) : null,
        annotations_json: JSON.stringify(envelope.annotations ?? []),
        interactive_exhibit_json: envelope.interactive_exhibit ? JSON.stringify(envelope.interactive_exhibit) : null,
        quiz_json: envelope.quiz ? JSON.stringify(envelope.quiz) : null,
      });
      const insertClaim = this.db.prepare<[string, string, string, string]>(`
        INSERT INTO known_claims (id, node_id, claim_text, source_item_id)
        VALUES (?, ?, ?, ?) ON CONFLICT(source_item_id, claim_text) DO NOTHING
      `);
      for (const claim of candidateClaims) insertClaim.run(randomUUID(), input.node_id, claim, id);
      return requireRow(this.getKnowledgeItem(id), 'Knowledge item insert did not return a row');
    });
  }

  getKnowledgeItem(id: string): KnowledgeItem | undefined {
    const row = this.db.prepare<[string], ItemRow>(`
      ${knowledgeItemsQuery} WHERE item.id = ?
    `).get(id);
    return row && toItem(row);
  }

  getItemForRawDocument(rawDocId: string): KnowledgeItem | undefined {
    const row = this.db.prepare<[string], ItemRow>(`${knowledgeItemsQuery} WHERE item.raw_doc_id = ?`).get(rawDocId);
    return row && toItem(row);
  }

  listKnowledgeItems(filter: KnowledgeItemFilter = {}): KnowledgeItem[] {
    return this.db.prepare<{
      topic_id: string | null;
      node_id: string | null;
      run_id: string | null;
    }, ItemRow>(`
      ${knowledgeItemsQuery}
      JOIN raw_document_attempts AS attempt ON attempt.id = item.raw_attempt_id
      WHERE (@topic_id IS NULL OR item.topic_id = @topic_id)
        AND (@node_id IS NULL OR item.node_id = @node_id)
        AND (@run_id IS NULL OR attempt.run_id = @run_id)
      ORDER BY item.created_at, item.id
    `).all({ topic_id: filter.topic_id ?? null, node_id: filter.node_id ?? null, run_id: filter.run_id ?? null })
      .map(toItem);
  }

  listRunItems(runId: string): KnowledgeItem[] {
    return this.listKnowledgeItems({ run_id: runId });
  }

  listNodeItems(nodeId: string): KnowledgeItem[] {
    return this.listKnowledgeItems({ node_id: nodeId });
  }

  listTopicItems(topicId: string): KnowledgeItem[] {
    return this.listKnowledgeItems({ topic_id: topicId });
  }

  countNodeItems(nodeId: string): number {
    return Number(this.db.prepare<[string]>("SELECT COUNT(*) FROM knowledge_items WHERE node_id = ?").pluck().get(nodeId));
  }

  listEmbeddedItems(topicId: string, embeddingIdentity: string): KnowledgeItem[] {
    return this.db.prepare<[string, string], ItemRow>(`
      ${knowledgeItemsQuery} WHERE item.topic_id = ? AND item.embedding_identity = ?
      ORDER BY item.created_at, item.id
    `).all(topicId, embeddingIdentity).map(toItem);
  }

  addRelatedUrl(itemId: string, url: string): boolean {
    return this.transaction(() => {
      const item = requireRow(this.db.prepare<[string], { source_url: string; related_urls: string }>(`
        SELECT source_url, related_urls FROM knowledge_items WHERE id = ?
      `).get(itemId), `Unknown knowledge item: ${itemId}`);
      const relatedUrls = parseJson<string[]>(item.related_urls);
      if (item.source_url === url || relatedUrls.includes(url)) return false;
      relatedUrls.push(url);
      this.db.prepare<[string, string]>('UPDATE knowledge_items SET related_urls = ? WHERE id = ?')
        .run(JSON.stringify(relatedUrls), itemId);
      return true;
    });
  }

  setKnowledgeItemRating(itemId: string, rating: UserRating): boolean {
    return this.db.prepare<[UserRating, string]>('UPDATE knowledge_items SET user_rating = ? WHERE id = ?')
      .run(rating, itemId).changes === 1;
  }

  listItemClaims(itemId: string): KnownClaim[] {
    return this.db.prepare<[string], ClaimRow>('SELECT * FROM known_claims WHERE source_item_id = ? ORDER BY rowid')
      .all(itemId).map(toClaim);
  }

  markItemRead(itemId: string): KnowledgeItem | undefined {
    const item = this.getKnowledgeItem(itemId);
    if (!item) return undefined;
    this.db.prepare<[string]>(`
      UPDATE knowledge_items SET is_read = 1, read_at = COALESCE(read_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      WHERE id = ?
    `).run(itemId);
    return this.getKnowledgeItem(itemId);
  }

  commitItemClaims(itemId: string, claims: readonly ClaimSelection[]): {
    item: KnowledgeItem; node: MapNode; claims: KnownClaim[];
  } | undefined {
    return this.transaction(() => {
      const item = this.getKnowledgeItem(itemId);
      if (!item) return undefined;
      if (!claims.length) throw new RepositoryInputError('至少选择一条论断');
      const current = new Map(this.listItemClaims(itemId).map((claim) => [claim.id, claim]));
      const edited = new Map<string, string>();
      const selections = claims.map(({ id, text }) => {
        const normalized = text.trim();
        if (!normalized) throw new RepositoryInputError('论断内容不能为空');
        if (id !== undefined) {
          if (!current.has(id)) throw new RepositoryInputError('所选论断不属于此卡片');
          const previous = edited.get(id);
          if (previous !== undefined && previous !== normalized) throw new RepositoryInputError('同一论断不能同时提交多个版本');
          edited.set(id, normalized);
        }
        return { id, text: normalized };
      });
      const lookup = this.db.prepare<[string, string], string>(`
        SELECT id FROM known_claims WHERE source_item_id = ? AND claim_text = ?
      `).pluck();
      const edit = this.db.prepare<[string, string]>(`
        UPDATE known_claims SET claim_text = ?, confirmed_by_user = 1,
          confirmed_at = COALESCE(confirmed_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
        WHERE id = ?
      `);
      const confirm = this.db.prepare<[string, string, string, string]>(`
        INSERT INTO known_claims (id, node_id, claim_text, source_item_id, confirmed_by_user, confirmed_at)
        VALUES (?, ?, ?, ?, 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
        ON CONFLICT(source_item_id, claim_text) DO UPDATE SET confirmed_by_user = 1,
          confirmed_at = COALESCE(known_claims.confirmed_at, excluded.confirmed_at)
      `);
      for (const { id, text } of selections) {
        const sameTextId = lookup.get(itemId, text);
        if (id !== undefined && (sameTextId === undefined || sameTextId === id)) edit.run(text, id);
        else confirm.run(randomUUID(), item.node_id, text, itemId);
      }
      this.markItemRead(itemId);
      const node = this.db.prepare<[string], MapNodeRow>(`
        SELECT ${mapNodeColumns} FROM curriculum_nodes WHERE id = ?
      `).get(item.node_id);
      return {
        item: requireRow(this.getKnowledgeItem(itemId), 'Read item could not be found'),
        node: toMapNode(requireRow(node, 'Read item has no curriculum node')),
        claims: this.listItemClaims(itemId),
      };
    });
  }

  listHighlights(topicId: string): UserHighlight[] {
    return this.db.prepare<[string], UserHighlight>(`
      SELECT * FROM user_highlights WHERE topic_id = ? ORDER BY created_at DESC, rowid DESC
    `).all(topicId);
  }

  addHighlight(input: UserHighlightInput): UserHighlight {
    const quote = input.quote_text.trim();
    if (!quote) throw new RepositoryInputError('高亮正文不能为空');
    const row = this.db.prepare<[string, string, string, string, string], UserHighlight>(`
      INSERT INTO user_highlights (id, topic_id, item_id, quote_text, note_text)
      SELECT ?, topic_id, id, ?, ? FROM knowledge_items WHERE topic_id = ? AND id = ?
      RETURNING *
    `).get(randomUUID(), quote, input.note_text ?? '', input.topic_id, input.item_id);
    if (!row) throw new RepositoryInputError('高亮卡片不属于此主题');
    return row;
  }

  deleteHighlight(highlightId: string): boolean {
    return this.db.prepare<[string]>('DELETE FROM user_highlights WHERE id = ?').run(highlightId).changes === 1;
  }

  listStudyMessages(scope: StudyScope): StudyMessage[] {
    const itemId = scope.scope_type === 'COMPANION' ? scope.itemId : null;
    return this.db.prepare<[string, StudyScope['scope_type'], string | null], StudyMessageRow>(`
      SELECT * FROM study_chats WHERE topic_id = ? AND scope_type = ? AND item_id IS ? ORDER BY rowid
    `).all(scope.topicId, scope.scope_type, itemId).map(toStudyMessage);
  }

  appendStudyExchange(scope: StudyScope, question: string, answer: string, citations: readonly StudyCitation[]): [StudyMessage, StudyMessage] {
    return this.transaction(() => {
      const itemId = scope.scope_type === 'COMPANION' ? scope.itemId : null;
      const sourceIds = scope.scope_type === 'SYNTHESIS' ? [...new Set(scope.sourceItemIds)] : [];
      const targets = itemId === null ? sourceIds : [itemId];
      const belongs = this.db.prepare<[string, string]>('SELECT 1 FROM knowledge_items WHERE id = ? AND topic_id = ?');
      if (!targets.length || targets.some((id) => !belongs.get(id, scope.topicId))) {
        throw new RepositoryInputError('研读来源必须属于此主题');
      }
      if (!question.trim() || !answer.trim()) throw new RepositoryInputError('研读问题和回答不能为空');
      if (citations.some(({ index, itemId: sourceId }) => !Number.isInteger(index) || targets[index - 1] !== sourceId)) {
        throw new RepositoryInputError('引用编号与本次选择的来源不一致');
      }
      const insert = this.db.prepare<[
        string, StudyScope['scope_type'], string, string | null, string, StudyMessage['role'], string, string,
      ], StudyMessageRow>(`
        INSERT INTO study_chats (id, scope_type, topic_id, item_id, source_item_ids_json, role, content, citations_json)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING *
      `);
      const add = (role: StudyMessage['role'], content: string, cited: readonly StudyCitation[]) => toStudyMessage(requireRow(
        insert.get(randomUUID(), scope.scope_type, scope.topicId, itemId, JSON.stringify(sourceIds), role, content, JSON.stringify(cited)),
        'Study chat insert did not return a row',
      ));
      return [add('user', question, []), add('assistant', answer, citations)];
    });
  }

  listConfirmedClaims(nodeId: string, limit = 30): KnownClaim[] {
    if (!Number.isInteger(limit) || limit < 0) throw new RangeError('Claim limit must be a non-negative integer');
    return this.db.prepare<[string, number], ClaimRow>(`
      SELECT id, node_id, claim_text, source_item_id, confirmed_by_user, confirmed_at, created_at FROM (
        SELECT *, rowid AS sequence, ROW_NUMBER() OVER (
          PARTITION BY claim_text ORDER BY confirmed_at DESC, rowid DESC
        ) AS duplicate_rank
        FROM known_claims WHERE node_id = ? AND confirmed_by_user = 1
      ) WHERE duplicate_rank = 1 ORDER BY confirmed_at DESC, sequence DESC LIMIT ?
    `).all(nodeId, Math.min(limit, 30)).map(toClaim);
  }

  listCandidateClaims(runId: string): KnownClaim[] {
    return this.db.prepare<[string], ClaimRow>(`
      SELECT claim.* FROM known_claims AS claim
      JOIN knowledge_items AS item ON item.id = claim.source_item_id
      JOIN raw_document_attempts AS attempt ON attempt.id = item.raw_attempt_id
      WHERE attempt.run_id = ? AND claim.confirmed_by_user = 0 ORDER BY claim.rowid
    `).all(runId).map(toClaim);
  }

  confirmClaimsForItems(itemIds: readonly string[]): number {
    return this.transaction(() => {
      const confirm = this.db.prepare<[string]>(`
        UPDATE known_claims SET confirmed_by_user = 1,
          confirmed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        WHERE source_item_id = ? AND confirmed_by_user = 0
      `);
      let confirmed = 0;
      for (const itemId of itemIds) confirmed += confirm.run(itemId).changes;
      return confirmed;
    });
  }

  addSearchFrontier(input: SearchFrontierInput): SearchFrontier {
    const row = this.db.prepare(`
      INSERT INTO search_frontiers (
        id, node_id, run_id, query_text, query_hash, intent_type, adapter_name,
        results_fetched, results_passed, executed_at, failure_reason
      ) VALUES (
        @id, @node_id, @run_id, @query_text, @query_hash, @intent_type, @adapter_name,
        @results_fetched, @results_passed, COALESCE(@executed_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')), @failure_reason
      ) RETURNING *
    `).get({
      ...input,
      id: input.id ?? randomUUID(),
      run_id: input.run_id ?? null,
      results_fetched: input.results_fetched ?? 0,
      results_passed: input.results_passed ?? 0,
      executed_at: input.executed_at ?? null,
      failure_reason: input.failure_reason ?? null,
    }) as SearchFrontier | undefined;
    return requireRow(row, 'Search frontier insert did not return a row');
  }

  listSearchFrontiers(nodeId: string): SearchFrontier[] {
    return this.db.prepare<[string], SearchFrontier>(`
      SELECT * FROM search_frontiers WHERE node_id = ? ORDER BY executed_at DESC, rowid DESC
    `).all(nodeId);
  }

  listRunSearchFrontiers(runId: string): SearchFrontier[] {
    return this.db.prepare<[string], SearchFrontier>(`
      SELECT frontier.* FROM pipeline_runs AS run
      JOIN search_frontiers AS frontier ON frontier.node_id = run.node_id AND frontier.run_id = run.id
      WHERE run.id = ? ORDER BY frontier.executed_at, frontier.rowid
    `).all(runId);
  }

  listRunAuditNodes(topicId: string): { id: string; title: string; code: string; archived: boolean }[] {
    return this.db.prepare<[string], { id: string; title: string; code: string; archived: number }>(`
      SELECT id, title, code, archived_at IS NOT NULL AS archived
      FROM curriculum_nodes WHERE topic_id = ? AND node_kind = 'CURRICULUM'
    `).all(topicId).map(row => ({ ...row, archived: row.archived === 1 }));
  }

  listManualRunIds(topicId: string): string[] {
    return this.db.prepare<[string], string>(`
      SELECT DISTINCT run.id FROM pipeline_runs AS run
      JOIN raw_document_attempts AS attempt ON attempt.run_id = run.id
      WHERE run.topic_id = ? AND attempt.source_adapter = 'manual'
    `).pluck().all(topicId);
  }

  listSearchRunIds(topicId: string): string[] {
    return this.db.prepare<[string], string>(`
      SELECT DISTINCT run.id FROM pipeline_runs AS run
      JOIN search_frontiers AS frontier ON frontier.node_id = run.node_id AND frontier.run_id = run.id
      WHERE run.topic_id = ?
    `).pluck().all(topicId);
  }

  incrementSearchFrontierPassed(id: string): SearchFrontier {
    const row = this.db.prepare<[string], SearchFrontier>(`
      UPDATE search_frontiers SET results_passed = results_passed + 1
      WHERE id = ? AND run_id IS NOT NULL AND failure_reason IS NULL AND results_passed >= 0 AND results_passed < results_fetched
        AND typeof(results_passed) = 'integer' AND typeof(results_fetched) = 'integer'
      RETURNING *
    `).get(id);
    return requireRow(row, `检索记录 ${id} 不存在、未关联运行或没有可计入的结果`);
  }

  addDeadLetter(input: DeadLetterInput): DeadLetter {
    const row = this.db.prepare(`
      INSERT INTO dead_letter (run_id, raw_doc_id, raw_attempt_id, stage, error, response_text, attempts)
      VALUES (@run_id, @raw_doc_id, @raw_attempt_id, @stage, @error, @response_text, @attempts)
      RETURNING *
    `).get({
      ...input,
      raw_doc_id: input.raw_doc_id ?? null,
      raw_attempt_id: input.raw_attempt_id ?? null,
      response_text: input.response_text ?? null,
      attempts: input.attempts ?? 1,
    }) as DeadLetter | undefined;
    return requireRow(row, 'Dead letter insert did not return a row');
  }

  listDeadLetters(runId: string): DeadLetter[] {
    return this.db.prepare<[string], DeadLetter>('SELECT * FROM dead_letter WHERE run_id = ? ORDER BY id').all(runId);
  }
}
