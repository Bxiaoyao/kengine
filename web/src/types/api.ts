import type { KnowledgeItem, KnownClaim, LearningRoadmap, ManagedTopic, MapNode, PipelineRun, Topic } from "../../../src/db/types";
import type { Discovery } from "../../../src/schemas/discovery";

type WithoutEmbedding<T> = T extends object ? Omit<T, "embedding"> : never;
export type Item = WithoutEmbedding<KnowledgeItem> & { adopted?: boolean };
export type { View } from "../route";
export interface Progress { total: number; mastered: number; percent: number }
export type TopicEntry = ManagedTopic & { progress: Progress };
export type RoadmapData = LearningRoadmap;
export interface IssueData {
  topic: Topic;
  items: Item[];
  progress: Progress;
  latestRun: PipelineRun | null;
  runItems: Item[];
  rejected: number;
}
export interface ItemDetail { item: Item; raw_markdown: string; published_at: string | null; claims: KnownClaim[] }
export interface CommittedItem { item: Item; node: MapNode; claims: KnownClaim[] }
export type { AuditAttempt, AuditFunnel, RunAudit, RunHistoryEntry, RunKind } from "../../../src/server/run-audit";
export interface LiveStage {
  stage: string;
  state: "started" | "completed" | "failed";
  progress: number;
  cost_cny: number | null;
  duration_ms: number;
}
export type {
  ClaimSelection, CurriculumNode, CurriculumPreview, LearningEntry, LearningRoadmap, ManagedTopic, MapNode, MapNodePatch, MapNoteInput,
  PipelineRun, StudyCitation, StudyMessage, Topic, TopicPatch as TopicUpdate, UserHighlight,
} from "../../../src/db/types";
export type { ReaderAnnotation, InteractiveExhibit, ComprehensionQuiz } from "../../../src/schemas/reader";
export type { Discovery, DiscoveryKind, DiscoverySource } from "../../../src/schemas/discovery";
export type DiscoveryPreview = Omit<Discovery, "explanation" | "example" | "boundary" | "practice" | "retest">;
export interface DiscoveryAttempt {
  id: string; discovery_id: string; discovery_version: number; kind: "FIRST" | "RETEST";
  first_answer: string | null; hint_used: boolean; due_at: string | null; recall_due_at?: string | null; recall_answer?: string | null;
  recall_verdict?: string | null; followup_status?: string | null;
}
export interface TodayDiscovery {
  day: string;
  reason: string | null;
  discovery: Discovery | DiscoveryPreview | null;
  revealed: boolean;
  first_attempt: DiscoveryAttempt | null;
  retest_attempt: DiscoveryAttempt | null;
  due_retests: Array<{
    discovery: Discovery;
    due_at: string;
    first_attempt: DiscoveryAttempt;
  }>;
  due_recalls?: Array<{
    discovery: Discovery;
    due_at: string;
    prompt: string;
    first_attempt: DiscoveryAttempt;
  }>;
  practice_waiting?: number;
  last_feedback: { id: string; event_type: string } | null;
  exhausted: boolean;
  empty_reason: string | null;
  alternates: Array<{ id: string; title: string; reason: string }>;
  continue_reading: { item_id: string; topic_id: string; title: string; heading: string | null } | null;
  open_questions: Array<{ id: string; question: string }>;
  explore?: {
    allowed: boolean;
    reason: string;
    unused_local: number;
    valuable: boolean;
    configured: boolean;
    estimate: { searches: number; bodies: number; worst_cny: number | null; unknown_prices: string[] };
  };
}
export interface QuestionHit {
  item_id: string; topic_id: string; topic_name: string; title: string; quote: string; source_url: string;
}
export interface QuestionAnswer {
  id: string; question: string; hits: QuestionHit[]; missing: string | null; used_model: false;
}
export interface ReadingProgress {
  item_id: string; heading: string | null; scroll_ratio: number | null; draft: string | null; updated_at: string;
}
export interface TrackTask {
  id: string; track_id: string; position: number; prompt: string; criteria: string[];
  status: "open" | "done" | "skipped"; first_answer: string | null; hint_used: boolean; verdict: string | null;
}
export interface LearningTrack {
  id: string; discovery_id: string; discovery_version: number; title: string;
  status: "active" | "stopped" | "completed"; topic_id: string | null; node_id: string | null; outcome: string | null;
}
export interface TrackView {
  track: LearningTrack; tasks: TrackTask[]; discovery: Discovery;
}
export interface AttachPreview {
  id: string; track_id: string; topic_id: string; node_id: string; summary: string; applied_at: string | null;
}
export interface ReviewItem {
  title: string; text: string; track_id: string | null; discovery_id: string | null;
  topic_id: string | null; node_id: string | null;
  sources: Array<{ title: string; url?: string; locator?: string; item_id?: string; topic_id?: string }>;
}
export interface ReviewSnapshot {
  can_explain: ReviewItem[]; made: ReviewItem[]; stuck: ReviewItem[];
}
