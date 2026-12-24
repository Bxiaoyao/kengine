import { useEffect, useState } from "react";
import { api } from "../api/client";
import { listBookmarks, toggleBookmark } from "../bookmarks";
import { TrackPanel } from "../components/TrackPanel";
import type { Discovery, TodayDiscovery, TopicEntry } from "../types/api";

function revealedDiscovery(discovery: TodayDiscovery["discovery"]): Discovery | null {
  return discovery && "explanation" in discovery ? discovery : null;
}

const kindLabel = { gap: "身边漏掉的前提", counterexample: "反例", explore: "自由探索" } as const;
const feedbackButtons = [
  { type: "known", label: "早就知道" },
  { type: "useful", label: "没想到，而且有用" },
  { type: "try", label: "想试试" },
  { type: "skip", label: "先跳过" },
  { type: "pause", label: "这个方向先暂停" },
] as const;

function key(prefix: string): string {
  return `${prefix}-${crypto.randomUUID()}`;
}

function dayLabel(day: string): string {
  const date = new Date(`${day}T12:00:00+08:00`);
  return Number.isFinite(date.getTime())
    ? new Intl.DateTimeFormat("zh-CN", { month: "long", day: "numeric", weekday: "long" }).format(date).replace("星期", " · 星期")
    : day;
}

export function DiscoverView({ hasTopics, topics, onContinue, onRead, onReview, onPrefs, onNewTopic, onChanged, notify }: {
  hasTopics: boolean; topics: TopicEntry[]; onContinue: () => void; onRead: (topicId: string, itemId: string) => void;
  onReview: () => void; onPrefs: () => void; onNewTopic: () => void; onChanged?: () => void; notify: (message: string) => void;
}) {
  const [today, setToday] = useState<TodayDiscovery | null>(null);
  const [failed, setFailed] = useState("");
  const [busy, setBusy] = useState(false);
  const [hintOpen, setHintOpen] = useState(false);
  const [whyOpen, setWhyOpen] = useState(false);
  const [bookmarks, setBookmarks] = useState(listBookmarks);
  const discovery = today?.discovery ?? null;
  const opened = revealedDiscovery(discovery);
  const revealed = !!today?.revealed;

  useEffect(() => {
    const controller = new AbortController();
    api.todayDiscovery(controller.signal).then(setToday).catch((error: Error) => {
      if (!controller.signal.aborted) setFailed(error.message);
    });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!discovery || !today) return;
    void api.discoveryEvent(discovery.id, {
      idempotencyKey: `visible-${today.day}-${discovery.id}`,
      version: discovery.version,
      type: "visible",
    }).catch(() => { /* Exposure is best-effort and must not block reading. */ });
  }, [discovery, today]);

  async function refreshExplore() {
    setBusy(true);
    try {
      const result = await api.refreshExplore({ acceptUnknown: today?.explore?.estimate.worst_cny === null });
      setToday(result.today);
      notify(result.reason);
    } catch (error) { notify((error as Error).message); }
    finally { setBusy(false); }
  }

  async function submitAnswer(firstAnswer: string, revealOnly = false) {
    if (!discovery) return;
    setBusy(true);
    try {
      const result = await api.practiceAttempt({
        idempotencyKey: key("first"),
        discoveryId: discovery.id,
        version: discovery.version,
        kind: "FIRST",
        firstAnswer: firstAnswer || undefined,
        revealOnly,
      });
      setToday(result.today);
    } catch (error) { notify((error as Error).message); }
    finally { setBusy(false); }
  }

  async function sendFeedback(type: (typeof feedbackButtons)[number]["type"]) {
    if (!discovery) return;
    setBusy(true);
    try {
      const result = await api.discoveryEvent(discovery.id, {
        idempotencyKey: key(type), version: discovery.version, type,
      });
      setToday(result.today);
      notify(type === "try" ? "已记下。明天可以先回忆一次，七天后会换一个场景再问你。" : "已记下这次反馈。");
    } catch (error) { notify((error as Error).message); }
    finally { setBusy(false); }
  }

  async function undoFeedback() {
    if (!discovery) return;
    setBusy(true);
    try {
      const result = await api.discoveryEvent(discovery.id, {
        idempotencyKey: key("undo"), version: discovery.version, type: "undo",
      });
      setToday(result.today);
      notify("已撤销上一次反馈。");
    } catch (error) { notify((error as Error).message); }
    finally { setBusy(false); }
  }

  async function scheduleRetest() {
    if (!discovery) return;
    setBusy(true);
    try {
      const result = await api.practiceAttempt({
        idempotencyKey: key("schedule"),
        discoveryId: discovery.id,
        version: discovery.version,
        kind: "FIRST",
        firstAnswer: today?.first_attempt?.first_answer ?? "",
        revealOnly: !today?.first_attempt?.first_answer,
        scheduleRetest: true,
      });
      const hadRetest = Boolean(today?.first_attempt?.due_at);
      setToday(result.today);
      notify(hadRetest ? "已安排明天先回忆一次。原来的换题复测日期不变。" : "已安排明天先回忆一次，以及七天后的换题复测。");
    } catch (error) { notify((error as Error).message); }
    finally { setBusy(false); }
  }

  if (failed) return <main className="page notice"><p>{failed}</p></main>;
  if (!today) return <main className="page notice" role="status">正在打开今日发现</main>;

  const dueCount = (today.due_recalls?.length ?? 0) + today.due_retests.length;
  const dueTitle = today.due_recalls?.[0]?.prompt ?? today.due_retests[0]?.discovery.retest.prompt ?? "暂无到期任务";
  const source = opened?.sources.find((item) => item.item_id && item.topic_id);
  const currentTopic = topics.find((topic) => topic.id === today.continue_reading?.topic_id) ?? topics[0];
  const marked = discovery ? bookmarks.includes(discovery.id) : false;

  return <main className="page discover">
    <header className="page-head">
      <div className="page-head-title">
        <h1>今日发现</h1>
        <span className="today-date">{dayLabel(today.day)}</span>
      </div>
      <button className="text-link" onClick={onPrefs}>发现偏好</button>
    </header>
    <p className="meta discover-safe">打开本页不会检索或产生费用</p>

    {!discovery ? <section className="paper discover-card">
      <h2>{today.exhausted ? "试学题已经轮完" : "今天先停在这里"}</h2>
      <p>{today.empty_reason}</p>
    </section> : <>
      <section className="hero">
        <div className="hero-art" aria-hidden="true" />
        <div className="hero-copy">
          <p className="hero-kicker">{kindLabel[discovery.kind]} · 约 {discovery.minutes} 分钟</p>
          <h2>{discovery.title}</h2>
          <p className="hero-prompt">{discovery.prompt}</p>
          {!revealed ? <div className="hero-actions">
            {discovery.choices?.map((choice) => <button key={choice.id} disabled={busy} onClick={() => void submitAnswer(choice.label)}>{choice.label}</button>)}
            <button className="explain" disabled={busy} onClick={() => void submitAnswer("", true)}>直接看解释</button>
          </div> : today.first_attempt?.first_answer && <p className="hero-answer">第一次想法：{today.first_attempt.first_answer}</p>}
          <button className="text-link why" onClick={() => setWhyOpen(true)}>为什么推荐</button>
        </div>
        <button className={"hero-save" + (marked ? " on" : "")} type="button" aria-pressed={marked}
          onClick={() => setBookmarks(toggleBookmark(discovery.id))}>{marked ? "取消收藏" : "收藏"}</button>
      </section>
      {revealed && opened && <section className="paper reveal">
        <h2>{opened.explanation}</h2>
        <div className="notice-box"><b>亲手试一次</b><p>{opened.example}</p></div>
        <p className="meta">{opened.boundary}</p>
        <ul className="discover-sources">
          {opened.sources.map((item) => <li key={(item.item_id ?? item.url ?? item.title)}>
            {item.item_id && item.topic_id
              ? <button className="text-link" onClick={() => onRead(item.topic_id!, item.item_id!)}>{item.title}</button>
              : item.url ? <a href={item.url} target="_blank" rel="noopener noreferrer">{item.title}</a>
              : <span>{item.title}</span>}
            {item.locator && <span className="meta"> · {item.locator}</span>}
          </li>)}
        </ul>
        <div className="discover-practice">
          <h3>最小练习</h3>
          <p>{opened.practice.prompt}</p>
          <button className="quiet" type="button" onClick={() => {
            setHintOpen(true);
            void api.discoveryEvent(opened.id, { idempotencyKey: `hint-${opened.id}`, version: opened.version, type: "hint" });
          }}>先给提示</button>
          {hintOpen && <p className="meta">{opened.practice.hint}</p>}
        </div>
        <div className="actions">
          {source && <button className="button" onClick={() => onRead(source.topic_id!, source.item_id!)}>精读全文</button>}
          {!today.first_attempt?.due_at && <button className="button secondary" disabled={busy} onClick={() => void scheduleRetest()}>七天后再试</button>}
          {today.first_attempt?.due_at && !today.first_attempt.recall_due_at && <button className="button secondary" disabled={busy} onClick={() => void scheduleRetest()}>明天先回忆一次</button>}
        </div>
        {today.first_attempt?.due_at && today.first_attempt.followup_status !== "cancelled" && <p className="meta">已安排换题复测，到期后会出现在本页。</p>}
        {today.first_attempt?.recall_due_at && !today.first_attempt.recall_answer && today.first_attempt.recall_verdict !== "cancelled" && <p className="meta">已安排次日回忆。到期后会出现在本页，也可以延期或取消。</p>}
        <div className="actions discover-feedback">
          {feedbackButtons.map((button) => <button key={button.type} className="choice" disabled={busy}
            aria-pressed={today.last_feedback?.event_type === button.type}
            onClick={() => void sendFeedback(button.type)}>{button.label}</button>)}
          {today.last_feedback && <button className="quiet" disabled={busy} onClick={() => void undoFeedback()}>撤销反馈</button>}
        </div>
        <TrackPanel discoveryId={opened.id} version={opened.version} topics={topics}
          onNewTopic={onNewTopic} onReview={onReview} notify={notify} />
      </section>}
    </>}
    {today.alternates.length > 0 && <div className="preview-pair">
      {today.alternates.map((item, index) => <article className="teaser" key={item.id}>
        <span className={"teaser-thumb thumb-" + (index % 2)} aria-hidden="true" />
        <span className="grow"><span className="meta">{item.reason}</span><strong className="text-title">{item.title}</strong></span>
      </article>)}
    </div>}
    <div className="home-bottom">
      <section>
        <div className="section-title"><h2>继续学习</h2>{hasTopics && <button className="text-link" onClick={onContinue}>学习路线</button>}</div>
        <div className="paper home-card">
          <div className="home-card-row">
            <div className="unit-icon" aria-hidden="true">读</div>
            <div className="grow">
              <p className="meta clip">{currentTopic ? currentTopic.name : "还没有学习主题"}{today.continue_reading ? " · 接着上次读到的位置" : " · 回到当前主题的下一步"}</p>
              <h3 className="clip">{today.continue_reading ? today.continue_reading.title : "打开学习路线"}</h3>
            </div>
            {today.continue_reading
              ? <button className="button secondary" onClick={() => onRead(today.continue_reading!.topic_id, today.continue_reading!.item_id)}>继续精读</button>
              : <button className="button secondary" onClick={onContinue}>{hasTopics ? "回到路线" : "新建主题"}</button>}
          </div>
          {currentTopic && currentTopic.progress.total > 0 && <div className="home-card-progress">
            <progress value={currentTopic.progress.mastered} max={currentTopic.progress.total} aria-label="学习进度" />
            <span className="meta">{currentTopic.progress.mastered} / {currentTopic.progress.total}</span>
          </div>}
        </div>
      </section>
      <section>
        <div className="section-title"><h2>到期复习</h2><button className="text-link" onClick={onReview}>查看全部</button></div>
        <div className="paper home-card">
          <div className="home-card-row">
            <div className="unit-icon orange" aria-hidden="true">复</div>
            <div className="grow">
              <p className="meta">{dueCount ? `今天有 ${dueCount} 项待复习` : "今天没有到期练习"}</p>
              <h3 className="clip">{dueTitle}</h3>
            </div>
            <button className="button" onClick={onReview}>{dueCount ? "开始复习" : "看记录"}</button>
          </div>
          <p className="meta">换个场景，不看原文再试一次。</p>
        </div>
      </section>
    </div>
    {today.explore && <section className="paper discover-card">
      <p className="section-label">外部资料</p>
      <p>{today.explore.reason}</p>
      {today.explore.allowed && <>
        <p className="meta">
          最多 {today.explore.estimate.searches} 次搜索、{today.explore.estimate.bodies} 篇正文。
          {today.explore.estimate.worst_cny === null
            ? `单价未知（${today.explore.estimate.unknown_prices.join("、") || "搜索"}），确认后仍受次数上限约束。`
            : `最坏约 ¥${today.explore.estimate.worst_cny.toFixed(2)}。`}
          打开本页不会自动检索。
        </p>
        <button className="button secondary" disabled={busy} onClick={() => void refreshExplore()}>
          {today.explore.estimate.worst_cny === null ? "确认未知费用后补充" : "补充外部资料"}
        </button>
      </>}
    </section>}
    {whyOpen && discovery && <div className="why-layer">
      <section className="paper">
        <h2>为什么推荐</h2>
        <p>{discovery.why}</p>
        {today.reason && <p className="meta">{today.reason}</p>}
        <button className="button" onClick={() => setWhyOpen(false)}>知道了</button>
      </section>
    </div>}
  </main>;
}
