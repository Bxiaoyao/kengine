import type { TopicEntry } from "../types/api";
import type { WorkspaceView } from "../route";

const areas: Array<{ view: WorkspaceView; label: string; icon: string }> = [
  { view: "discover", label: "今日发现", icon: "M12 3a9 9 0 1 0 9 9 9 9 0 0 0-9-9Zm4.8 4.2-3 6.6-6.6 3 3-6.6Z" },
  { view: "roadmap", label: "学习路线", icon: "M5 21V4m0 0h12l4 4-4 4H5m0 2h9l4 3-4 3H5" },
  { view: "issue", label: "资料库", icon: "M4 4v16M8 4v16M12 4v16M16 5l5 14" },
  { view: "review", label: "复盘", icon: "M3 12a9 9 0 1 0 2.6-6.4L3 8m0-5v5h5m4-1v5l3.2 2.1" },
];

function Icon({ d }: { d: string }) {
  return <svg className="rail-icon" viewBox="0 0 24 24" aria-hidden="true"><path d={d} /></svg>;
}

export function Rail({ topics, topicId, view, dueCount, discoveryPages, open, onClose, onView, onTopic, onNewTopic, onManage, onPrefs }: {
  topics: TopicEntry[]; topicId: string; view: WorkspaceView; dueCount: number; discoveryPages: boolean; open: boolean;
  onClose: () => void; onView: (view: WorkspaceView) => void; onTopic: (id: string) => void;
  onNewTopic: () => void; onManage: () => void; onPrefs: () => void;
}) {
  const shown = discoveryPages ? areas : areas.filter((area) => area.view !== "discover" && area.view !== "review");
  const homeView = discoveryPages ? "discover" : "roadmap";
  return <>
    {open && <button className="rail-shade" aria-label="关闭导航" onClick={onClose} />}
    <aside className={"rail" + (open ? " open" : "")} aria-label="工作台导航">
      <button className="rail-brand" onClick={() => onView(homeView)} aria-label={discoveryPages ? "Kengine 今日发现" : "Kengine 学习路线"}>
        <svg viewBox="0 0 38 40" aria-hidden="true">
          <path fill="#155844" d="M2 8 14 2v32L2 28zm15 8L35 3v11L18 24Z" />
          <path fill="#64967f" d="m17 19 19 11-10 6-9-6Z" />
          <path fill="#c37d40" d="m17 3 6 3-6 5Z" />
        </svg>
        Kengine
      </button>
      <nav className="rail-nav">
        {shown.map((area) => <button key={area.view} className={"rail-link" + (view === area.view ? " active" : "")}
          onClick={() => { onView(area.view); onClose(); }}>
          <Icon d={area.icon} />
          {area.label}
          {area.view === "review" && dueCount > 0 && <em>{dueCount}</em>}
        </button>)}
      </nav>
      <div className="rail-topics">
        <div className="rail-title">
          <span>我的主题</span>
          <button className="icon-btn" aria-label="新建主题" onClick={onNewTopic}>＋</button>
        </div>
        {topics.map((topic) => <button key={topic.id} className={"rail-link topic" + (topic.id === topicId && view !== "discover" && view !== "review" ? " active" : "")}
          onClick={() => { onTopic(topic.id); onClose(); }}>
          <i className="topic-dot" />
          <span className="grow clip">{topic.name}</span>
        </button>)}
        <button className="rail-link muted" onClick={() => { onManage(); onClose(); }}>管理主题</button>
      </div>
      <div className="rail-foot">
        <button className="rail-link" onClick={() => { onPrefs(); onClose(); }}>偏好设置</button>
        <p className="rail-status">本地工作台</p>
      </div>
    </aside>
  </>;
}
