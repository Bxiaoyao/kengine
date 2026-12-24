import type { MapNode, MapNodePatch, MapNoteInput, MapNodePosition, TopicMap } from "../../../src/db/types";
import { readRun } from "./sse";
import type {
  AttachPreview, ClaimSelection, CommittedItem, CurriculumNode, CurriculumPreview, IssueData, Item, ItemDetail, LearningEntry, LiveStage, ManagedTopic,
  QuestionAnswer, ReadingProgress, ReviewSnapshot, RoadmapData, RunAudit, RunHistoryEntry, StudyCitation, StudyMessage, TodayDiscovery, Topic, TopicEntry, TopicUpdate, TrackView, UserHighlight,
} from "../types/api";

const path = encodeURIComponent;
type Rating = "useful" | "meh" | "trash";
const apiBase = (import.meta.env.VITE_API_BASE ?? "/api").replace(/\/$/u, "") || "/api";

async function response(url: string, method = "GET", data?: unknown, signal?: AbortSignal): Promise<Response> {
  const result = await fetch(apiBase + url, {
    method, signal,
    ...(data === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) }),
  });
  if (!result.ok) {
    const content = await result.json().catch(() => null) as { error?: { message?: string } } | null;
    throw new Error(content?.error?.message ?? "请求失败（" + result.status + "）");
  }
  return result;
}

async function json<T>(url: string, method = "GET", data?: unknown, signal?: AbortSignal): Promise<T> {
  return (await response(url, method, data, signal)).json() as Promise<T>;
}

const topicPath = (id: string) => "/topics/" + path(id);
const roadmapPath = (topicId: string) => topicPath(topicId) + "/roadmap";
const stepPath = (topicId: string, nodeId: string) => roadmapPath(topicId) + "/" + path(nodeId);
const itemPath = (id: string) => "/items/" + path(id);
type TopicInput = { name: string; domainType: Topic["domain_type"]; background?: string };
type StudyAnswer = { messages: StudyMessage[]; answer: string; citations: StudyCitation[] };
export const api = {
  topics: (signal?: AbortSignal) => json<{ topics: TopicEntry[]; discoveryEnabled?: boolean }>("/topics", "GET", undefined, signal),
  managedTopics: (signal?: AbortSignal) => json<{ topics: TopicEntry[] }>("/topics?includeArchived=true", "GET", undefined, signal),
  createTopic: (input: TopicInput) => json<{ topic: Topic }>("/topics", "POST", input),
  updateTopic: (topicId: string, input: TopicUpdate) => json<{ topic: ManagedTopic }>(topicPath(topicId), "PATCH", input),
  curriculumDraft: (topicId: string, signal?: AbortSignal) =>
    json<{ preview: CurriculumPreview | null }>(topicPath(topicId) + "/curriculum-preview", "GET", undefined, signal),
  previewCurriculum: (topicId: string) =>
    json<{ preview: CurriculumPreview }>(topicPath(topicId) + "/curriculum-preview", "POST", {}),
  applyCurriculumPreview: (topicId: string, previewId: string) =>
    json<{ topic: ManagedTopic; nodes: CurriculumNode[] }>(topicPath(topicId) + "/curriculum-preview/" + path(previewId) + "/apply", "POST", {}),
  issue: (topicId: string, signal?: AbortSignal) => json<IssueData>(topicPath(topicId) + "/issue", "GET", undefined, signal),
  roadmap: (topicId: string, signal?: AbortSignal) => json<RoadmapData>(roadmapPath(topicId), "GET", undefined, signal),
  addRoadmapNote: (topicId: string, nodeId: string, input: { text: string }) =>
    json<{ entry: LearningEntry }>(stepPath(topicId, nodeId) + "/notes", "POST", input),
  setRoadmapCompletion: (topicId: string, nodeId: string, input: { completed: boolean; deliverable?: string }) =>
    json<{ node: CurriculumNode }>(stepPath(topicId, nodeId), "PATCH", input),
  map: (topicId: string, signal?: AbortSignal) => json<TopicMap & { topic: Topic }>(topicPath(topicId) + "/map", "GET", undefined, signal),
  updateNode: (nodeId: string, patch: MapNodePatch | MapNodePosition) => json<{ node: MapNode }>("/nodes/" + path(nodeId), "PATCH", patch),
  addNote: (topicId: string, input: MapNoteInput) => json<{ node: MapNode }>(topicPath(topicId) + "/notes", "POST", input),
  deleteNote: (nodeId: string) => response("/nodes/" + path(nodeId), "DELETE"),
  detail: (itemId: string, signal?: AbortSignal) => json<ItemDetail>(itemPath(itemId), "GET", undefined, signal),
  commitClaims: (itemId: string, input: { claims: ClaimSelection[] }) => json<CommittedItem>(itemPath(itemId) + "/commit-claims", "POST", input),
  markRead: (itemId: string) => json<{ item: Item }>(itemPath(itemId) + "/read", "PATCH", { read: true }),
  todayDiscovery: (signal?: AbortSignal) => json<TodayDiscovery>("/discoveries/today", "GET", undefined, signal),
  discoveryEvent: (discoveryId: string, input: { idempotencyKey: string; version: number; type: string; payload?: Record<string, unknown> }) =>
    json<{ today: TodayDiscovery }>("/discoveries/" + path(discoveryId) + "/events", "POST", input),
  practiceAttempt: (input: {
    idempotencyKey: string; discoveryId: string; version: number; kind: "FIRST" | "RETEST" | "RECALL";
    firstAnswer?: string; revealOnly?: boolean; scheduleRetest?: boolean; hintUsed?: boolean;
  }) => json<{ today: TodayDiscovery }>("/practice/attempts", "POST", input),
  practiceFollowup: (input: { discoveryId: string; version: number; kind: "RECALL" | "RETEST"; action: "defer" | "cancel" }) =>
    json<{ today: TodayDiscovery }>("/practice/followups", "POST", input),
  askQuestion: (input: { question: string; topicIds?: string[]; save?: boolean }) => json<QuestionAnswer>("/questions", "POST", input),
  questions: (signal?: AbortSignal) => json<{ questions: Array<{ id: string; question: string; status: string }> }>("/questions", "GET", undefined, signal),
  resolveQuestion: (id: string) => json<{ question: { id: string; status: string } }>("/questions/" + path(id), "PATCH", { status: "answered" }),
  refreshExplore: (input: { acceptUnknown?: boolean }) => json<{ status: string; reason: string; today: TodayDiscovery }>("/discoveries/explore", "POST", input),
  readingProgress: (itemId: string, signal?: AbortSignal) => json<{ progress: ReadingProgress | null }>(itemPath(itemId) + "/progress", "GET", undefined, signal),
  saveReadingProgress: (itemId: string, input: { heading?: string | null; scrollRatio?: number | null; draft?: string | null }) =>
    json<{ progress: ReadingProgress }>(itemPath(itemId) + "/progress", "PATCH", input),
  trackForDiscovery: (discoveryId: string, version: number, signal?: AbortSignal) =>
    json<{ track: TrackView | null }>("/tracks?discoveryId=" + path(discoveryId) + "&version=" + version, "GET", undefined, signal),
  startTrack: (input: { discoveryId: string; version: number }) => json<TrackView>("/tracks", "POST", input),
  submitTrackTask: (trackId: string, position: number, input: { firstAnswer: string; hintUsed?: boolean }) =>
    json<TrackView>("/tracks/" + path(trackId) + "/tasks/" + position, "POST", input),
  verifyTrackTask: (trackId: string, position: number, verdict: "independent" | "hinted" | "missed") =>
    json<TrackView>("/tracks/" + path(trackId) + "/tasks/" + position + "/verify", "POST", { verdict }),
  skipTrackTask: (trackId: string, position: number) =>
    json<TrackView>("/tracks/" + path(trackId) + "/tasks/" + position + "/skip", "POST", {}),
  stopTrack: (trackId: string, explanation?: string) =>
    json<TrackView>("/tracks/" + path(trackId) + "/stop", "POST", explanation ? { explanation } : {}),
  previewTrackAttach: (trackId: string, input: { topicId: string; nodeId: string }) =>
    json<{ preview: AttachPreview }>("/tracks/" + path(trackId) + "/attach-preview", "POST", input),
  applyTrackAttach: (trackId: string, previewId: string) =>
    json<{ track: TrackView; preview: AttachPreview; node_status: string }>("/tracks/" + path(trackId) + "/attach", "POST", { previewId }),
  review: (signal?: AbortSignal) => json<ReviewSnapshot>("/review", "GET", undefined, signal),
  reviewExport: async () => (await response("/review/export")).text(),
  rateItem: (itemId: string, input: { rating: Rating; banDomain?: boolean }) => json<{ item: Item }>(itemPath(itemId) + "/rating", "PATCH", input),
  companionHistory: (itemId: string, signal?: AbortSignal) => json<{ messages: StudyMessage[] }>(itemPath(itemId) + "/companion/history", "GET", undefined, signal),
  askCompanion: (itemId: string, input: { question: string; quote?: string }) => json<StudyAnswer>(itemPath(itemId) + "/companion/chat", "POST", input),
  synthesisHistory: (topicId: string, signal?: AbortSignal) => json<{ messages: StudyMessage[] }>(topicPath(topicId) + "/synthesis/history", "GET", undefined, signal),
  askSynthesis: (topicId: string, input: { question: string; itemIds: string[] }) => json<StudyAnswer>(topicPath(topicId) + "/synthesis/chat", "POST", input),
  highlights: (topicId: string, signal?: AbortSignal) => json<{ highlights: UserHighlight[] }>("/highlights?topicId=" + path(topicId), "GET", undefined, signal),
  addHighlight: (input: { topicId: string; itemId: string; quoteText: string; noteText?: string }) => json<{ highlight: UserHighlight }>("/highlights", "POST", input),
  deleteHighlight: (id: string) => response("/highlights", "DELETE", { id }),
  runs: (topicId: string, signal?: AbortSignal) => json<{ runs: RunHistoryEntry[] }>(topicPath(topicId) + "/runs", "GET", undefined, signal),
  audit: (runId: string, signal?: AbortSignal) => json<RunAudit>("/runs/" + path(runId) + "/audit", "GET", undefined, signal),
  rescue: (rawDocId: string, attemptId?: number) =>
    json<{ item: Item }>("/audit/" + path(rawDocId) + "/rescue" + (attemptId === undefined ? "" : `?attemptId=${attemptId}`), "POST", {}),
  blacklist: (domain: string) => json<{ domains: string[] }>("/blacklist", "POST", { domain }),
  radar: async (topicId: string, input: { nodeId: string; limit?: number; incremental: boolean }, onStage: (stage: LiveStage) => void) =>
    readRun(await response(topicPath(topicId) + "/radar/stream", "POST", input), onStage),
  clip: async (topicId: string, input: { nodeId: string; title?: string; url?: string; content?: string; publishedAt?: string }, onStage: (stage: LiveStage) => void) =>
    readRun(await response(topicPath(topicId) + "/clip/stream", "POST", input), onStage),
};
