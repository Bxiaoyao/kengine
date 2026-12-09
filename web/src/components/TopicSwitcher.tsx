import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import type { TopicEntry } from "../types/api";

const domainLabels = {
  OPEN_TECH: "开放技术",
  HIGH_NOISE_OPS: "高噪音运营",
  CREATIVE_WORKFLOW: "创意工作流",
} as const;

function progressLabel(topic: TopicEntry): string {
  const { mastered, total, percent } = topic.progress;
  if (!total) return "尚未开节点";
  return `${mastered}/${total} · ${percent}%`;
}

export function TopicSwitcher({ topics, topicId, onTopic, onNewTopic, onManageTopics }: {
  topics: TopicEntry[];
  topicId: string;
  onTopic: (id: string) => void;
  onNewTopic: () => void;
  onManageTopics: () => void;
}) {
  const listId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const selected = topics.find((topic) => topic.id === topicId) ?? topics[0];

  const filtered = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase("zh-CN");
    if (!needle) return topics;
    return topics.filter((topic) => {
      const haystack = `${topic.name} ${domainLabels[topic.domain_type]}`.toLocaleLowerCase("zh-CN");
      return haystack.includes(needle);
    });
  }, [topics, query]);

  useEffect(() => {
    if (!open) return;
    const index = Math.max(0, filtered.findIndex((topic) => topic.id === topicId));
    setActiveIndex(index === -1 ? 0 : index);
    const timer = window.setTimeout(() => searchRef.current?.focus(), 0);
    return () => window.clearTimeout(timer);
  }, [open, filtered, topicId]);

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  if (!topics.length || !selected) return null;

  function choose(topic: TopicEntry) {
    onTopic(topic.id);
    setOpen(false);
    setQuery("");
  }

  function onTriggerKeyDown(event: ReactKeyboardEvent<HTMLButtonElement>) {
    if (event.key === "ArrowDown" || event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      setOpen(true);
    }
  }

  function onSearchKeyDown(event: ReactKeyboardEvent<HTMLInputElement>) {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActiveIndex((index) => Math.min(index + 1, Math.max(filtered.length - 1, 0)));
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      setActiveIndex((index) => Math.max(index - 1, 0));
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      const topic = filtered[activeIndex];
      if (topic) choose(topic);
      return;
    }
    if (event.key === "Home") {
      event.preventDefault();
      setActiveIndex(0);
      return;
    }
    if (event.key === "End") {
      event.preventDefault();
      setActiveIndex(Math.max(filtered.length - 1, 0));
    }
  }

  return (
    <div className="topic-switcher" ref={rootRef}>
      <button
        type="button"
        className="topic-switcher-trigger"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => setOpen((value) => !value)}
        onKeyDown={onTriggerKeyDown}
      >
        <span className="topic-switcher-copy">
          <span className="topic-switcher-name">{selected.name}</span>
          <span className="topic-switcher-meta meta">
            {domainLabels[selected.domain_type]} · {progressLabel(selected)}
          </span>
        </span>
        <span className="topic-switcher-caret" aria-hidden="true" />
      </button>

      {open && (
        <div className="topic-switcher-panel" role="presentation">
          <label className="topic-switcher-search">
            <span className="sr-only">搜索主题</span>
            <input
              ref={searchRef}
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setActiveIndex(0);
              }}
              onKeyDown={onSearchKeyDown}
              placeholder="搜索主题名称"
              autoComplete="off"
              spellCheck={false}
            />
          </label>
          <ul
            id={listId}
            className="topic-switcher-list"
            role="listbox"
            aria-label="学习方向"
          >
            {filtered.length === 0 && (
              <li className="topic-switcher-empty meta" role="presentation">没有匹配的主题</li>
            )}
            {filtered.map((topic, index) => {
              const active = index === activeIndex;
              const current = topic.id === selected.id;
              return (
                <li key={topic.id} role="option" aria-selected={current}>
                  <button
                    type="button"
                    className={[
                      "topic-switcher-option",
                      active ? "is-active" : "",
                      current ? "is-current" : "",
                    ].filter(Boolean).join(" ")}
                    onMouseEnter={() => setActiveIndex(index)}
                    onClick={() => choose(topic)}
                  >
                    <span className="topic-switcher-option-copy">
                      <span className="topic-switcher-option-name">{topic.name}</span>
                      <span className="meta">{domainLabels[topic.domain_type]}</span>
                    </span>
                    <span className="topic-switcher-option-progress metric">{progressLabel(topic)}</span>
                  </button>
                </li>
              );
            })}
          </ul>
          <div className="topic-switcher-footer">
            <button type="button" className="quiet" onClick={() => { setOpen(false); onNewTopic(); }}>新建主题</button>
            <button type="button" className="quiet" onClick={() => { setOpen(false); onManageTopics(); }}>管理主题</button>
          </div>
        </div>
      )}
    </div>
  );
}
