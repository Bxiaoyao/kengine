import type { Repository } from "../../db/index.js";
import { RepositoryConflictError, RepositoryInputError } from "../../db/errors.js";
import type { AttachPreview, LearningTrack, TrackTask } from "../../db/track-repo.js";
import type { Discovery } from "../../schemas/discovery.js";
import { loadToday, resolveDiscovery } from "./today.js";

export interface TrackView {
  track: LearningTrack;
  tasks: TrackTask[];
  discovery: Discovery;
}

export interface ReviewItem {
  title: string;
  text: string;
  track_id: string | null;
  discovery_id: string | null;
  topic_id: string | null;
  node_id: string | null;
  sources: Array<{ title: string; url?: string; locator?: string; item_id?: string; topic_id?: string }>;
}

export interface ReviewSnapshot {
  can_explain: ReviewItem[];
  made: ReviewItem[];
  stuck: ReviewItem[];
}

function compact(value: string): string {
  return value.replace(/\s+/gu, "").toLowerCase();
}

export function evidenceNeedles(discovery: Discovery): string[] {
  const needles = discovery.sources.flatMap((source) => [source.locator, source.title].filter((item): item is string => Boolean(item)));
  const quotes = discovery.explanation.match(/「[^」]{8,180}」/gu) ?? [];
  needles.push(...quotes.map((quote) => quote.slice(1, -1)));
  return [...new Set(needles.filter((item) => compact(item).length >= 4))];
}

export function answerHasEvidence(answer: string, discovery: Discovery): boolean {
  const text = compact(answer);
  if (text.length < 4) return false;
  return evidenceNeedles(discovery).some((needle) => {
    const value = compact(needle);
    return text.includes(value) || (text.length >= 8 && value.includes(text));
  });
}

export function tasksFor(discovery: Discovery): Array<{ prompt: string; criteria: string[] }> {
  return [
    {
      prompt: `找出并写下「${discovery.title}」所依据的原句或出处定位。`,
      criteria: ["答案能对上出处定位、来源标题或解释中的原句", "不把演示数字当成已经核实的事实"],
    },
    {
      prompt: "写出一个这段依据不能直接照搬的条件。",
      criteria: [discovery.boundary, "写明适用边界，而不是只重复结论"],
    },
    {
      prompt: "用自己的话写一段带边界的判断。",
      criteria: [...discovery.practice.criteria, "写明这段判断不能推出什么"],
    },
  ];
}

function revealed(repo: Repository, discovery: Discovery): boolean {
  return Boolean(repo.discoveries.getAttempt(discovery.id, discovery.version, "FIRST"))
    || repo.discoveries.listEvents(discovery.id).some((event) => event.event_type === "opened");
}

function requireDiscovery(repo: Repository, discoveryId: string, version: number): Discovery {
  const discovery = resolveDiscovery(repo.discoveries, discoveryId, version);
  if (!discovery) throw new RepositoryInputError("找不到这道发现题");
  return discovery;
}

function viewOf(repo: Repository, track: LearningTrack): TrackView {
  const discovery = requireDiscovery(repo, track.discovery_id, track.discovery_version);
  return { track, tasks: repo.tracks.listTasks(track.id), discovery };
}

function maybeComplete(repo: Repository, trackId: string): LearningTrack {
  const tasks = repo.tracks.listTasks(trackId);
  if (tasks.some((task) => task.status === "open")) return repo.tracks.getTrack(trackId)!;
  const outcome = tasks.find((task) => task.position === 3)?.first_answer ?? null;
  return repo.tracks.setTrackStatus(trackId, "completed", outcome);
}

export function loadTrack(repo: Repository, discoveryId: string, version: number): TrackView | null {
  const track = repo.tracks.findLatest(discoveryId, version);
  return track ? viewOf(repo, track) : null;
}

export function startTrack(repo: Repository, discoveryId: string, version: number): TrackView {
  const discovery = requireDiscovery(repo, discoveryId, version);
  if (!revealed(repo, discovery)) throw new RepositoryConflictError("先看完解释，再决定要不要深入这个方向");
  return repo.transaction(() => {
    const existing = repo.tracks.findLatest(discovery.id, discovery.version);
    if (existing?.status === "active" || existing?.status === "completed") return viewOf(repo, existing);
    if (existing?.status === "stopped") {
      return viewOf(repo, repo.tracks.setTrackStatus(existing.id, "active"));
    }
    return viewOf(repo, repo.tracks.createTrack({
      discovery_id: discovery.id,
      discovery_version: discovery.version,
      title: discovery.title,
      tasks: tasksFor(discovery),
    }));
  });
}

export function submitTask(repo: Repository, trackId: string, position: number, answer: string, hintUsed = false): TrackView {
  const track = repo.tracks.getTrack(trackId);
  if (!track) throw new RepositoryInputError("找不到这项深入练习");
  if (track.status !== "active") throw new RepositoryConflictError("这项练习已经结束，可以先重新打开再继续");
  const content = answer.trim();
  if (!content) throw new RepositoryInputError("请先写下这次答案");
  if (content.length > 4_000) throw new RepositoryInputError("答案不能超过 4000 个字符");
  const task = repo.tracks.getTask(trackId, position);
  if (!task) throw new RepositoryInputError("找不到这项短任务");
  repo.tracks.saveAnswer(trackId, position, content, hintUsed);
  return viewOf(repo, repo.tracks.getTrack(trackId)!);
}

export function verifyTask(
  repo: Repository, trackId: string, position: number, verdict: "independent" | "hinted" | "missed",
): TrackView {
  const track = repo.tracks.getTrack(trackId);
  if (!track) throw new RepositoryInputError("找不到这项深入练习");
  if (track.status !== "active") throw new RepositoryConflictError("这项练习已经结束");
  const task = repo.tracks.getTask(trackId, position);
  if (!task) throw new RepositoryInputError("找不到这项短任务");
  if (!task.first_answer) throw new RepositoryConflictError("请先写下第一次答案，再对照验收要点");
  const discovery = requireDiscovery(repo, track.discovery_id, track.discovery_version);
  if (position === 1 && verdict === "independent" && !answerHasEvidence(task.first_answer, discovery)) {
    throw new RepositoryConflictError("第一次任务需要写下能对上的出处或原句，才能记为独立完成");
  }
  const stored = task.hint_used && verdict === "independent" ? "hinted" : verdict;
  repo.transaction(() => {
    repo.tracks.finishTask(trackId, position, "done", stored);
    maybeComplete(repo, trackId);
  });
  return viewOf(repo, repo.tracks.getTrack(trackId)!);
}

export function skipTask(repo: Repository, trackId: string, position: number): TrackView {
  const track = repo.tracks.getTrack(trackId);
  if (!track) throw new RepositoryInputError("找不到这项深入练习");
  if (track.status !== "active") throw new RepositoryConflictError("这项练习已经结束");
  if (!repo.tracks.getTask(trackId, position)) throw new RepositoryInputError("找不到这项短任务");
  repo.transaction(() => {
    repo.tracks.finishTask(trackId, position, "skipped", "unanswered");
    maybeComplete(repo, trackId);
  });
  return viewOf(repo, repo.tracks.getTrack(trackId)!);
}

export function stopTrack(repo: Repository, trackId: string, explanation?: string): TrackView {
  const track = repo.tracks.getTrack(trackId);
  if (!track) throw new RepositoryInputError("找不到这项深入练习");
  const text = explanation?.trim() ?? "";
  if (text.length > 4_000) throw new RepositoryInputError("解释不能超过 4000 个字符");
  return viewOf(repo, repo.tracks.setTrackStatus(trackId, "stopped", text || track.outcome));
}

function attachSummary(repo: Repository, track: LearningTrack, topicId: string, nodeId: string): string {
  const topic = repo.getTopic(topicId);
  const node = repo.getNode(topicId, nodeId);
  if (!topic || topic.id !== topicId || topic.archived_at) throw new RepositoryInputError("所选主题不存在或已归档");
  if (!node || node.id !== nodeId && node.code !== nodeId) throw new RepositoryInputError("所选节点不属于这个主题");
  const discovery = requireDiscovery(repo, track.discovery_id, track.discovery_version);
  const sources = discovery.sources.map((source) => source.locator ? `${source.title}（${source.locator}）` : source.title).join("；");
  const outcome = track.outcome || repo.tracks.getTask(track.id, 3)?.first_answer || "尚未写下带边界的判断";
  return [
    `将把发现《${discovery.title}》挂到「${topic.name} / ${node.code} ${node.title}」。`,
    `成果：${outcome}`,
    `依据：${sources}`,
    "这次只追加一条学习笔记，不会提交节点成果，不会确认论断，也不会改路线结构。",
  ].join("\n");
}

export function previewAttach(repo: Repository, trackId: string, topicId: string, nodeId: string): AttachPreview {
  const track = repo.tracks.getTrack(trackId);
  if (!track) throw new RepositoryInputError("找不到这项深入练习");
  const node = repo.getNode(topicId, nodeId);
  if (!node) throw new RepositoryInputError("所选节点不属于这个主题");
  return repo.tracks.savePreview({
    track_id: trackId,
    topic_id: topicId,
    node_id: node.id,
    summary: attachSummary(repo, track, topicId, node.id),
  });
}

export function applyAttach(repo: Repository, trackId: string, previewId: string): { track: TrackView; preview: AttachPreview; node_status: string } {
  const track = repo.tracks.getTrack(trackId);
  if (!track) throw new RepositoryInputError("找不到这项深入练习");
  const preview = repo.tracks.getPreview(previewId);
  if (!preview || preview.track_id !== trackId) throw new RepositoryInputError("找不到这次挂接预览");
  const node = repo.getNode(preview.topic_id, preview.node_id);
  if (!node) throw new RepositoryInputError("所选节点不属于这个主题");
  return repo.transaction(() => {
    if (!preview.applied_at) {
      const note = repo.addLearningNote(preview.topic_id, preview.node_id, preview.summary);
      if (!note) throw new RepositoryInputError("所选节点不属于这个主题");
      repo.tracks.attachTrack(trackId, preview.topic_id, preview.node_id);
      repo.tracks.markPreviewApplied(previewId);
    }
    const current = repo.getNode(preview.topic_id, preview.node_id)!;
    return { track: viewOf(repo, repo.tracks.getTrack(trackId)!), preview: repo.tracks.getPreview(previewId)!, node_status: current.status };
  });
}

function sourcesOf(discovery: Discovery | undefined): ReviewItem["sources"] {
  return discovery?.sources.map((source) => ({
    title: source.title, url: source.url, locator: source.locator, item_id: source.item_id, topic_id: source.topic_id,
  })) ?? [];
}

export function loadReview(repo: Repository, now: Date): ReviewSnapshot {
  const tracks = repo.tracks.listTracks();
  const can_explain: ReviewItem[] = [];
  const made: ReviewItem[] = [];
  const stuck: ReviewItem[] = [];
  for (const track of tracks) {
    const discovery = resolveDiscovery(repo.discoveries, track.discovery_id, track.discovery_version);
    const tasks = repo.tracks.listTasks(track.id);
    const third = tasks.find((task) => task.position === 3);
    const retest = repo.discoveries.getAttempt(track.discovery_id, track.discovery_version, "RETEST");
    const itemBase = {
      title: track.title,
      track_id: track.id,
      discovery_id: track.discovery_id,
      topic_id: track.topic_id,
      node_id: track.node_id,
      sources: sourcesOf(discovery),
    };
    if (third?.status === "done" && third.first_answer) {
      can_explain.push({ ...itemBase, text: third.first_answer });
    } else if (retest?.verdict === "independent" && retest.first_answer) {
      can_explain.push({ ...itemBase, text: retest.first_answer });
    }
    if (track.outcome) made.push({ ...itemBase, text: track.outcome });
    if (track.status !== "completed" && tasks.some((task) => task.status === "open")) {
      stuck.push({ ...itemBase, text: track.status === "stopped" ? "中途停下，还有短任务未做完。" : "深入练习还没做完。" });
    }
  }
  const today = loadToday(repo, now);
  const seenQuestions = new Set<string>();
  for (const question of today.open_questions) {
    if (seenQuestions.has(question.question)) continue;
    seenQuestions.add(question.question);
    stuck.push({
      title: question.question, text: "这个问题还留着，没有当成已经学会。",
      track_id: null, discovery_id: null, topic_id: null, node_id: null, sources: [],
    });
  }
  for (const due of today.due_retests) {
    stuck.push({
      title: due.discovery.title, text: "换情境复测已到期，还没有独立验证。",
      track_id: null, discovery_id: due.discovery.id, topic_id: null, node_id: null, sources: sourcesOf(due.discovery),
    });
  }
  return { can_explain, made, stuck };
}

export function exportReviewMarkdown(review: ReviewSnapshot): string {
  const section = (title: string, items: ReviewItem[]) => {
    const lines = [`## ${title}`, ""];
    if (!items.length) lines.push("暂无。", "");
    for (const item of items) {
      lines.push(`### ${item.title}`, "", item.text, "");
      if (item.sources.length) {
        lines.push("依据：");
        for (const source of item.sources) {
          const locator = source.locator ? ` · ${source.locator}` : "";
          const link = source.url ? ` ${source.url}` : "";
          lines.push(`- ${source.title}${locator}${link}`);
        }
        lines.push("");
      }
    }
    return lines;
  };
  return ["# 学习记录", "", ...section("我现在能解释什么", review.can_explain), ...section("做出过什么", review.made), ...section("还卡在哪里", review.stuck)].join("\n");
}
