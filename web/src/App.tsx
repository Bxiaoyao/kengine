import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { api } from "./api/client";
import { AuditDrawer } from "./components/AuditDrawer";
import { ClipModal } from "./components/ClipModal";
import { Dialog } from "./components/Dialog";
import { FormActions, FormField } from "./components/FormField";
import { PrefsDialog } from "./components/PrefsDialog";
import { Rail } from "./components/Rail";
import { SearchModal } from "./components/SearchModal";
import { TopBar } from "./components/TopBar";
import { TopicManager } from "./components/TopicManager";
import type { IssueData, RoadmapData, RunAudit, RunHistoryEntry, Topic, TopicEntry } from "./types/api";
import { discoveryPagesEnabled, preferredHome, saveDiscoveryPages, saveHome, type HomeStart } from "./home";
import { parseRoute, routeHash, type Route } from "./route";
import { DiscoverView } from "./views/DiscoverView";
import { IssueView } from "./views/IssueView";
import { ReaderView } from "./views/ReaderView";
import { MapSynthesisView } from "./views/MapSynthesisView";
import { ReviewView } from "./views/ReviewView";
import { RoadmapView, type ScanEstimate, type ScanOutcome } from "./views/RoadmapView";

const domainNames: Record<Topic["domain_type"], string> = {
  OPEN_TECH: "开放技术", HIGH_NOISE_OPS: "高噪运营", CREATIVE_WORKFLOW: "创意工作流",
};
const stages: Record<string, string> = {
  queued: "准备", stage1: "规划搜索词", stage2_search: "搜索", stage2_fetch: "读取正文",
  stage3_l0_l1: "去掉广告和重复", stage3_l2_embedding: "比对相似内容", stage3_l2_fold: "合并相似内容",
  stage3_l3: "判断有没有新知识", stage4: "提炼要点",
};
const lastTopicKey = "kengine.last-topic";

function currentRoute(): Route {
  return parseRoute(window.location.hash);
}

function navigate(route: Route) {
  window.location.hash = routeHash(route);
}

function lastTopic(): string {
  try { return localStorage.getItem(lastTopicKey) ?? ""; } catch { return ""; }
}

function scanOutcome(nodeId: string, { run, items, attempts }: RunAudit): ScanOutcome {
  const count = (status: NonNullable<(typeof attempts)[number]["funnel_status"]>) =>
    attempts.filter(attempt => attempt.funnel_status === status).length;
  const prefiltered = attempts.filter(attempt => attempt.funnel_status === "REJECT_L0_SPAM" && !attempt.has_body).length;
  const searchFailures = run.api_calls.filter(call => call.kind === "search" && call.ok === false).length;
  const breakdown: [number, string][] = [
    [searchFailures, "次搜索请求失败"],
    [prefiltered, "条候选在抓取前被排除"],
    [count("FETCH_FAILED"), "篇未能获取正文"],
    [count("REJECT_L0_SPAM") - prefiltered, "篇未通过正文粗筛"],
    [count("REJECT_L1_DUPLICATE") + count("REJECT_L2_SIMILAR"), "篇重复或近似"],
    [count("REJECT_L3_LOW_DELTA"), "篇与节点不够相关或增量不足"],
    [count("EXTRACTION_FAILED") + count("PROCESSING_FAILED"), "篇处理异常"],
  ];
  const details = breakdown.flatMap(([amount, label]) => amount ? [`${amount} ${label}`] : []);
  return {
    nodeId, runId: run.id,
    title: items.length ? `新增 ${items.length} 篇学习资料` : "本轮没有新增资料",
    detail: [`进入采集 ${run.total_fetched ?? 0} 篇`, ...details].join(" · "),
  };
}

function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.floor(sorted.length / 2)];
}

function scanEstimate(runs: RunHistoryEntry[]): ScanEstimate | undefined {
  const recent = runs.filter(run => run.kind === "radar").slice(0, 8);
  const seconds = median(recent.flatMap(run => run.duration_ms === null ? [] : [run.duration_ms / 1000]));
  if (seconds === null) return undefined;
  return { seconds, cost: median(recent.flatMap(run => run.estimated_cost_cny === null ? [] : [run.estimated_cost_cny])) };
}

function NewTopicDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (topic: Topic) => void }) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const input = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    try {
      const result = await api.createTopic({
        name: String(input.get("name") ?? ""),
        domainType: input.get("domainType") as Topic["domain_type"],
        background: String(input.get("background") ?? "").trim() || undefined,
      });
      onCreated(result.topic);
    } catch (error) { setError((error as Error).message); }
    finally { setBusy(false); }
  }
  return <Dialog title="新建学习主题" description="结合你的目标，从公开资料生成 L1–L4 学习路线。" onClose={onClose}>
    <form className="form-stack" onSubmit={create}>
      <FormField label="主题名称"><input name="name" required maxLength={300} placeholder="例如 Agent 评测与回归" autoFocus /></FormField>
      <FormField label="领域类型" hint="领域类型决定默认搜索源和去噪规则。"><select name="domainType">{Object.entries(domainNames).map(([value, name]) => <option value={value} key={value}>{name}</option>)}</select></FormField>
      <FormField label="已有经验与学习目标"><textarea name="background" rows={4} maxLength={5000} placeholder="例如已能开发 Agent，想补齐评测与回归流程" /></FormField>
      {error && <p className="inline-error" role="alert">{error}</p>}
      <FormActions onCancel={onClose}><button className="button" disabled={busy}>{busy ? "正在检索并编排路线" : "生成四阶路线"}</button></FormActions>
    </form>
  </Dialog>;
}

export function App() {
  const [route, setRoute] = useState(currentRoute);
  const [rememberedTopic, setRememberedTopic] = useState(lastTopic);
  const [home, setHome] = useState(preferredHome);
  const [localDiscovery, setLocalDiscovery] = useState(discoveryPagesEnabled);
  const [serverDiscovery, setServerDiscovery] = useState(true);
  const [topics, setTopics] = useState<TopicEntry[] | null>(null);
  const [topicsLoadedEpoch, setTopicsLoadedEpoch] = useState(-1);
  const [issue, setIssue] = useState<IssueData | null>(null);
  const [roadmap, setRoadmap] = useState<RoadmapData | null>(null);
  const [problem, setProblem] = useState("");
  const [epoch, setEpoch] = useState(0);
  const [newTopic, setNewTopic] = useState(false);
  const [manageTopics, setManageTopics] = useState(false);
  const [openPanel, setOpenPanel] = useState<{ kind: "clip"; nodeId?: string; url?: string } | { kind: "audit"; runId?: string } | null>(null);
  const [radar, setRadar] = useState<{ topicId: string; nodeId: string; batch: boolean; message: string } | null>(null);
  const [lastScan, setLastScan] = useState<{ topicId: string; outcome: ScanOutcome } | null>(null);
  const [estimate, setEstimate] = useState<{ topicId: string; value?: ScanEstimate } | null>(null);
  const [toast, setToast] = useState("");
  const [railOpen, setRailOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [lastSearch, setLastSearch] = useState("");
  const [prefsOpen, setPrefsOpen] = useState(false);
  const [dueCount, setDueCount] = useState(0);
  const timeout = useRef<number>();
  const notify = useCallback((message: string) => {
    clearTimeout(timeout.current);
    setToast(message);
    timeout.current = window.setTimeout(() => setToast(""), 6500);
  }, []);
  const refresh = useCallback(() => setEpoch(value => value + 1), []);
  useEffect(() => {
    const listen = () => setRoute(currentRoute());
    window.addEventListener("hashchange", listen);
    return () => { window.removeEventListener("hashchange", listen); clearTimeout(timeout.current); };
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    api.topics(controller.signal).then(result => {
      if (controller.signal.aborted) return;
      setTopics(result.topics);
      setServerDiscovery(result.discoveryEnabled !== false);
      setTopicsLoadedEpoch(epoch);
    }).catch((error: Error) => {
      if (!controller.signal.aborted) { setTopics([]); setProblem(error.message); notify(error.message); }
    });
    return () => controller.abort();
  }, [epoch, notify]);
  useEffect(() => {
    const controller = new AbortController();
    api.todayDiscovery(controller.signal).then((today) => {
      if (!controller.signal.aborted) setDueCount((today.due_recalls?.length ?? 0) + today.due_retests.length + (today.practice_waiting ?? 0));
    }).catch(() => { /* The due badge is optional. */ });
    return () => controller.abort();
  }, [epoch]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setSearchQuery("");
        setSearchOpen(true);
      }
      if (event.key === "Escape") setRailOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const chosenTopic = topics?.find(topic => topic.id === route.topicId)
    ?? topics?.find(topic => topic.id === rememberedTopic) ?? topics?.[0];
  const topicId = chosenTopic?.id ?? "";
  const discoveryPages = serverDiscovery && localDiscovery;
  const bareHome = !route.topicId && route.view === "roadmap";
  const startView = !discoveryPages && (home === "discover" || home === "review") ? "roadmap" : home;
  const reviewHome = discoveryPages && (route.view === "review" || (bareHome && startView === "review"));
  const discoverHome = discoveryPages && !reviewHome && (route.view === "discover" || (bareHome && (startView === "discover" || (topics !== null && !topicId))));
  const issueHome = !reviewHome && !discoverHome && bareHome && startView === "issue" && !!topicId;
  const requestedView = !discoveryPages && (route.view === "discover" || route.view === "review") ? "roadmap" : route.view;
  const view = reviewHome ? "review" : discoverHome ? "discover" : issueHome ? "issue" : route.topicId && route.topicId !== topicId ? "roadmap" : requestedView;
  const nodeId = route.topicId === topicId ? route.nodeId ?? "" : "";
  useEffect(() => {
    if (topicsLoadedEpoch !== epoch) return;
    if (!discoveryPages && (route.view === "discover" || route.view === "review")) {
      navigate({ topicId, view: "roadmap" });
      return;
    }
    if (route.view === "discover" || route.view === "review") return;
    if (!route.topicId && topics && !topicId && discoveryPages) navigate({ topicId: "", view: "discover" });
    else if (route.topicId && route.topicId !== topicId) navigate({ topicId, view: "roadmap" });
  }, [route.topicId, route.view, topicId, topics, topicsLoadedEpoch, epoch, discoveryPages]);
  useEffect(() => {
    if (!topicId || route.view === "discover" || route.view === "review" || (route.topicId && route.topicId !== topicId)) return;
    setRememberedTopic(topicId);
    try { localStorage.setItem(lastTopicKey, topicId); } catch { /* Topic selection still works without storage. */ }
  }, [route.topicId, route.view, topicId]);
  useEffect(() => {
    if (!topicId || (view !== "roadmap" && view !== "issue")) return;
    const controller = new AbortController();
    setProblem("");
    const request = view === "roadmap"
      ? api.roadmap(topicId, controller.signal).then(data => { if (!controller.signal.aborted) setRoadmap(data); })
      : api.issue(topicId, controller.signal).then(data => { if (!controller.signal.aborted) setIssue(data); });
    request.catch((error: Error) => {
      if (!controller.signal.aborted) { setProblem(error.message); notify(error.message); }
    });
    return () => controller.abort();
  }, [topicId, view, epoch, notify]);
  useEffect(() => {
    if (!topicId) return;
    const controller = new AbortController();
    api.runs(topicId, controller.signal).then(({ runs }) => {
      if (!controller.signal.aborted) setEstimate({ topicId, value: scanEstimate(runs) });
    }).catch(() => { /* Estimates are optional hints. */ });
    return () => controller.abort();
  }, [topicId, epoch]);
  const activeIssue = issue?.topic.id === topicId ? issue : null;
  const activeRoadmap = roadmap?.topic.id === topicId ? roadmap : null;
  const from = view === "reader" ? route.from ?? "roadmap" : view;
  const onRead = (itemId: string, sourceNode?: string) => {
    setLastSearch("");
    navigate({ topicId, view: "reader", itemId, from, nodeId: sourceNode || nodeId || undefined });
  };
  const onBack = (sourceNode?: string) => from === "discover"
    ? navigate({ topicId: "", view: "discover" })
    : from === "review" ? navigate({ topicId: "", view: "review" })
    : navigate({ topicId, view: from, nodeId: nodeId || sourceNode });
  const onSelect = (selectedNodeId: string) => navigate({ topicId, view: "roadmap", nodeId: selectedNodeId });
  const onClip = (selectedNodeId?: string, url?: string) => setOpenPanel({ kind: "clip", nodeId: selectedNodeId, url });
  const onAudit = (runId?: string) => setOpenPanel({ kind: "audit", runId });
  async function scan(nodeIds: string[]) {
    if (!topicId || radar || !nodeIds.length) return;
    const batch = nodeIds.length > 1;
    setLastScan(null);
    let added = 0;
    let failed = 0;
    try {
      for (const [index, selectedNodeId] of nodeIds.entries()) {
        const prefix = batch ? `第 ${index + 1} / ${nodeIds.length} 个节点 · ` : "";
        setRadar({ topicId, nodeId: selectedNodeId, batch, message: prefix + "正在准备检索" });
        try {
          const incremental = activeRoadmap?.items.some(item => item.node_id === selectedNodeId) ?? false;
          const result = await api.radar(topicId, { nodeId: selectedNodeId, incremental }, (stage) => {
            setRadar({ topicId, nodeId: selectedNodeId, batch, message: prefix + (stages[stage.stage] ?? stage.stage) + " · " + stage.progress + "%" });
          });
          added += result.items.length;
          if (!batch) {
            const outcome = scanOutcome(selectedNodeId, result);
            setLastScan({ topicId, outcome });
            notify(outcome.title + "。");
          }
        } catch (error) {
          failed++;
          if (!batch) notify((error as Error).message);
        }
        if (batch) refresh();
      }
      if (batch) notify(`本阶段检索完成：新增 ${added} 篇资料${failed ? `，${failed} 个节点检索失败` : ""}。`);
    } finally { setRadar(null); refresh(); }
  }
  const openView = (next: "discover" | "review" | "roadmap" | "issue" | "map") => navigate(next === "discover" || next === "review" ? { topicId: "", view: next } : { topicId, view: next, nodeId: next === "roadmap" ? nodeId : undefined });
  return <div className="app-shell">
    <Rail topics={topics ?? []} topicId={topicId} view={view === "reader" ? (route.from ?? "roadmap") : view} dueCount={discoveryPages ? dueCount : 0} discoveryPages={discoveryPages} open={railOpen}
      onClose={() => setRailOpen(false)} onView={openView} onTopic={(id) => navigate({ topicId: id, view: "roadmap" })}
      onNewTopic={() => setNewTopic(true)} onManage={() => setManageTopics(true)} onPrefs={() => setPrefsOpen(true)} />
    <div className="app-frame">
    <TopBar canClip={!!topicId} onMenu={() => setRailOpen(true)} onSearch={() => { setSearchQuery(""); setSearchOpen(true); }}
      onAudit={() => topicId ? onAudit() : notify("先选择一个主题，再查看雷达审计。")}
      onClip={() => topicId ? onClip(view === "roadmap" ? nodeId : undefined) : notify("先选择一个主题，再导入资料。")} />
    {topicId && view === "reader" && route.itemId
      ? <ReaderView itemId={route.itemId} key={route.itemId} onBack={onBack}
        backLabel={from === "discover" ? "返回今日发现" : from === "review" ? "返回学习记录" : from === "issue" ? "返回资料库" : from === "map" ? "返回知识图谱" : "返回学习路线"}
        onReturnSearch={lastSearch ? () => { setSearchQuery(lastSearch); setSearchOpen(true); } : undefined}
        onAttach={discoveryPages ? () => navigate({ topicId: "", view: "discover" }) : undefined}
        onChanged={refresh} notify={notify} />
      : topicId && view === "map" ? <MapSynthesisView key={topicId} topicId={topicId} onRead={onRead} onOpenNode={onSelect}
        onReview={() => discoveryPages ? navigate({ topicId: "", view: "review" }) : navigate({ topicId, view: "roadmap" })} notify={notify} />
      : view === "issue" && activeIssue ? <IssueView issue={activeIssue} onRead={onRead}
        onRoadmap={() => navigate({ topicId, view: "roadmap" })} onAudit={onAudit} onClip={onClip} />
      : view === "roadmap" && activeRoadmap ? <RoadmapView key={topicId} roadmap={activeRoadmap} nodeId={nodeId}
        onSelect={onSelect} onRead={onRead} onScan={selected => void scan(selected)} onClip={onClip}
        onChanged={refresh} notify={notify} onAudit={onAudit} scanBusy={!!radar}
        onManage={() => setManageTopics(true)} onNewTopic={() => setNewTopic(true)}
        scanProgress={radar?.topicId === topicId ? radar : undefined}
        scanEstimate={estimate?.topicId === topicId ? estimate.value : undefined}
        scanOutcome={lastScan?.topicId === topicId ? lastScan.outcome : undefined} />
      : view === "discover" ? <DiscoverView hasTopics={!!topicId} topics={topics ?? []} notify={notify} onChanged={refresh}
        onContinue={() => topicId ? navigate({ topicId, view: "roadmap" }) : setNewTopic(true)}
        onRead={(nextTopicId, itemId) => { setLastSearch(""); navigate({ topicId: nextTopicId, view: "reader", itemId, from: "discover" }); }}
        onReview={() => navigate({ topicId: "", view: "review" })}
        onPrefs={() => setPrefsOpen(true)}
        onNewTopic={() => setNewTopic(true)} />
      : view === "review" ? <ReviewView topicId={topicId} topicName={chosenTopic?.name} refreshKey={epoch} notify={notify} onChanged={refresh}
        onOpenMap={() => topicId ? navigate({ topicId, view: "map" }) : undefined}
        onOpenNode={(nodeId) => topicId ? navigate({ topicId, view: "roadmap", nodeId }) : undefined}
        onRead={(nextTopicId, itemId) => { setLastSearch(""); navigate({ topicId: nextTopicId, view: "reader", itemId, from: "review" }); }}
        onSearch={(query) => { setSearchQuery(query ?? ""); setSearchOpen(true); }}
        onDiscover={() => navigate({ topicId: "", view: "discover" })} />
        : <main className="page workspace-empty">
          <h1>{topics === null ? "正在打开工作台" : problem ? "工作台暂不可用" : topicId ? "正在打开" + (view === "issue" ? "资料库" : "学习路线") : "从一个学习方向开始"}</h1>
          {problem ? <><p>{problem}</p><button className="button" onClick={refresh}>重试</button></>
            : topics && !topicId && <><p>为一个想掌握的方向生成路线，逐步完成任务并记录学习过程。</p>
              <button className="button" onClick={() => setNewTopic(true)}>新建学习主题</button></>}
        </main>}
    {newTopic && <NewTopicDialog onClose={() => setNewTopic(false)} onCreated={(topic) => {
      setNewTopic(false); navigate({ topicId: topic.id, view: "roadmap" }); refresh();
    }} />}
    {manageTopics && <TopicManager selectedTopicId={topicId} onClose={() => setManageTopics(false)}
      onOpen={(id) => {
        setManageTopics(false);
        navigate({ topicId: id, view: "roadmap" });
        refresh();
      }} onChanged={refresh} onNewTopic={() => setNewTopic(true)} />}
    {openPanel?.kind === "clip" && topicId && <ClipModal key={topicId} topicId={topicId} initialNodeId={openPanel.nodeId}
      initialUrl={openPanel.url}
      onClose={() => setOpenPanel(null)} onRead={onRead} onChanged={refresh} />}
    {openPanel?.kind === "audit" && topicId && <AuditDrawer key={topicId} topicId={topicId} initialRunId={openPanel.runId}
      onClose={() => setOpenPanel(null)} onRead={onRead} onChanged={refresh} />}
    {searchOpen && <SearchModal initial={searchQuery} canClip={!!topicId} onClose={() => { setSearchOpen(false); refresh(); }} notify={notify}
      onClip={() => topicId ? onClip() : notify("先选择一个主题，再导入资料。")}
      onRead={(nextTopicId, itemId, query) => {
        setLastSearch(query);
        navigate({ topicId: nextTopicId, view: "reader", itemId, from: view === "discover" || view === "review" ? view : "issue" });
      }} />}
    {prefsOpen && <PrefsDialog home={home} discoveryPages={localDiscovery} serverDiscovery={serverDiscovery} onClose={() => setPrefsOpen(false)}
      onSave={(next: HomeStart, pages: boolean) => {
        saveHome(next); setHome(next); saveDiscoveryPages(pages); setLocalDiscovery(pages);
        notify("已保存，启动页下次打开时生效。");
      }} />}
    {toast && <div className="toast" role="status"><span>{toast}</span><button onClick={() => setToast("")}>关闭</button></div>}
    </div>
  </div>;
}
