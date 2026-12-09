import type {
  DomainType,
  FunnelStatus,
  ItemType,
  KnowledgeEnvelope,
  LearningStage,
  NodeStatus,
  UserRating,
} from '../schemas/index.js';

export interface TopicInput {
  id?: string;
  name: string;
  domain_type: DomainType;
  user_background?: string | null;
}

export interface Topic extends TopicInput {
  id: string;
  user_background: string | null;
  created_at: string;
}

export interface ManagedTopic extends Topic {
  pinned_at: string | null;
  archived_at: string | null;
}

export interface TopicPatch {
  name?: string;
  background?: string | null;
  pinned?: boolean;
  archived?: boolean;
}

export interface FactAnchor {
  url: string;
  title: string;
  snippet: string;
  source_adapter: string;
  published_at?: string;
  updated_at?: string;
}

export interface CurriculumNodeInput {
  code: string;
  stage: LearningStage;
  title: string;
  deliverable: string;
  prerequisite_ids?: readonly string[];
  search_hints?: readonly string[];
  status?: NodeStatus;
  order_index?: number;
}

export interface CurriculumNode extends CurriculumNodeInput {
  id: string;
  topic_id: string;
  prerequisite_ids: string[];
  search_hints: string[];
  status: NodeStatus;
  order_index: number;
}

export interface CurriculumPreview {
  id: string;
  created_at: string;
  nodes: CurriculumNodeInput[];
  anchors: FactAnchor[];
  changes: CurriculumChange[];
}

export interface CurriculumChange {
  kind: 'added' | 'updated' | 'removed';
  code: string;
  title: string;
  previous_title?: string;
}

export interface LearningEntry {
  id: string;
  node_id: string;
  kind: 'note' | 'completed' | 'reopened';
  text: string;
  created_at: string;
}

export interface LearningRoadmap {
  topic: ManagedTopic;
  nodes: CurriculumNode[];
  anchors: FactAnchor[];
  items: {
    id: string;
    node_id: string;
    title: string;
    item_type: ItemType;
    is_read: boolean;
    read_at: string | null;
  }[];
  entries: LearningEntry[];
  archived_entries: (LearningEntry & { node_title: string; node_code: string })[];
}

export interface MapNode extends CurriculumNode {
  node_kind: 'CURRICULUM' | 'NOTE';
  pos_x: number | null;
  pos_y: number | null;
  note_text?: string;
}

export interface MapNodePosition {
  pos_x?: number;
  pos_y?: number;
}

export interface MapNodePatch extends MapNodePosition {
  status?: NodeStatus;
  title?: string;
  note_text?: string;
}

export interface MapNoteInput extends MapNodePosition {
  title: string;
  note_text?: string;
  stage?: LearningStage;
}

export interface TopicMap {
  nodes: MapNode[];
  edges: { from: string; to: string }[];
  items: { id: string; node_id: string; title: string; item_type: ItemType; is_read: boolean }[];
}

export interface RunInput {
  id?: string;
  topic_id: string;
  node_id?: string | null;
}

type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

export type ApiCallTelemetry = { [key: string]: JsonValue };

export interface RunTotals {
  total_fetched: number;
  total_passed: number;
  search_api_calls: number;
  prompt_tokens: number;
  completion_tokens: number;
  estimated_cost_cny: number | null;
  duration_ms: number;
  api_calls?: readonly ApiCallTelemetry[];
  stage_timings_ms?: Readonly<Record<string, number>>;
  notices?: readonly string[];
}

export interface PipelineRun {
  id: string;
  topic_id: string;
  node_id: string | null;
  total_fetched: number | null;
  total_passed: number | null;
  search_api_calls: number | null;
  prompt_tokens: number | null;
  completion_tokens: number | null;
  estimated_cost_cny: number | null;
  duration_ms: number | null;
  api_calls: ApiCallTelemetry[];
  stage_timings_ms: Record<string, number>;
  notices: string[];
  created_at: string;
  finished_at: string | null;
}

export interface RawDocumentFields {
  simhash: string | null;
  title: string | null;
  source_adapter: string | null;
  published_at: string | null;
  raw_markdown: string | null;
  funnel_status: FunnelStatus | null;
  reject_reason: string | null;
  folded_into_item_id: string | null;
}

export interface RawDocumentInput extends Partial<RawDocumentFields> {
  id?: string;
  run_id: string;
  node_id: string;
  canonical_url: string;
}

export interface RawDocument extends RawDocumentFields {
  id: string;
  run_id: string;
  node_id: string;
  canonical_url: string;
  created_at: string;
}

export interface RawDocumentAttempt extends RawDocumentFields {
  id: number;
  raw_doc_id: string;
  run_id: string;
  node_id: string;
  canonical_url: string;
  is_original: boolean;
  is_duplicate: boolean;
  created_at: string;
}

export interface RecordedRawDocument {
  document: RawDocument;
  attempt: RawDocumentAttempt;
  isDuplicate: boolean;
}

export interface SimhashDocument {
  id: string;
  attempt_id: number;
  canonical_url: string;
  simhash: string;
}

export interface KnowledgeItemInput {
  id?: string;
  topic_id: string;
  node_id: string;
  raw_doc_id: string;
  raw_attempt_id?: number;
  source_url: string;
  envelope: KnowledgeEnvelope;
  embedding?: { identity: string; vector: readonly number[] } | null;
}

export interface KnowledgeItemFields {
  id: string;
  topic_id: string;
  node_id: string;
  raw_doc_id: string;
  raw_attempt_id: number;
  source_url: string;
  related_urls: string[];
  user_rating: UserRating;
  embedding: { identity: string; vector: number[] } | null;
  created_at: string;
  is_read?: boolean;
  read_at?: string | null;
}

export type KnowledgeItem = KnowledgeItemFields & KnowledgeEnvelope;

export interface KnowledgeItemFilter {
  topic_id?: string;
  node_id?: string;
  run_id?: string;
}

export interface KnownClaim {
  id: string;
  node_id: string;
  claim_text: string;
  source_item_id: string | null;
  confirmed_by_user: boolean;
  confirmed_at: string | null;
  created_at: string;
}

export interface UserHighlightInput {
  topic_id: string;
  item_id: string;
  quote_text: string;
  note_text?: string;
}

export interface UserHighlight extends UserHighlightInput {
  id: string;
  note_text: string;
  created_at: string;
}

export type StudyScope =
  | { scope_type: 'COMPANION'; topicId: string; itemId: string }
  | { scope_type: 'SYNTHESIS'; topicId: string; sourceItemIds?: readonly string[] };

export interface StudyCitation {
  index: number;
  itemId: string;
  title: string;
}

export interface StudyMessage {
  id: string;
  scope_type: StudyScope['scope_type'];
  topic_id: string;
  item_id: string | null;
  source_item_ids: string[];
  role: 'user' | 'assistant';
  content: string;
  citations: StudyCitation[];
  created_at: string;
}

export interface ClaimSelection {
  id?: string;
  text: string;
}

export interface SearchFrontierInput {
  id?: string;
  node_id: string;
  run_id?: string | null;
  query_text: string;
  query_hash: string;
  intent_type: ItemType;
  adapter_name: string;
  results_fetched?: number;
  results_passed?: number;
  executed_at?: string;
  failure_reason?: string | null;
}

export interface SearchFrontier extends SearchFrontierInput {
  id: string;
  run_id: string | null;
  results_fetched: number;
  results_passed: number;
  executed_at: string;
  failure_reason: string | null;
}

export interface DeadLetterInput {
  run_id: string;
  raw_doc_id?: string | null;
  raw_attempt_id?: number | null;
  stage: string;
  error: string;
  response_text?: string | null;
  attempts?: number;
}

export interface DeadLetter extends DeadLetterInput {
  id: number;
  raw_doc_id: string | null;
  raw_attempt_id: number | null;
  response_text: string | null;
  attempts: number;
  created_at: string;
}
