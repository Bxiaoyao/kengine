import type { KnowledgeItem, KnownClaim, LearningRoadmap, ManagedTopic, MapNode, PipelineRun, Topic } from "../../../src/db/types";

type WithoutEmbedding<T> = T extends object ? Omit<T, "embedding"> : never;
export type Item = WithoutEmbedding<KnowledgeItem>;
export type View = "roadmap" | "issue" | "reader" | "map";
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
