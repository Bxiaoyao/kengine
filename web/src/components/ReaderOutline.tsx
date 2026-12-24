import { useEffect, useState } from "react";

export type OutlineHeading = { element: HTMLElement; text: string; level: 2 | 3 };

export function readingMinutes(text: string): number {
  const cjk = text.match(/[\u3400-\u9fff]/gu)?.length ?? 0;
  const words = text.replace(/[\u3400-\u9fff]/gu, " ").match(/[A-Za-z0-9][\w'-]*/gu)?.length ?? 0;
  return Math.max(1, Math.ceil(words / 220 + cjk / 450));
}

const contentsHeading = /^(table of contents|contents|toc|目录|本文目录)$/iu;

export function outlineOf(body: HTMLElement): OutlineHeading[] {
  const selector = body.querySelector("h2") ? "h2, h3" : "h1:not(.sr-only), h2, h3";
  const headings = [...body.querySelectorAll<HTMLElement>(selector)]
    .map(element => ({ element, text: element.textContent?.trim() ?? "", level: element.tagName === "H3" ? 3 as const : 2 as const }))
    .filter(({ text }) => text.length > 0 && !contentsHeading.test(text));
  return headings.length >= 2 ? headings : [];
}

export function useReadingProgress(body: HTMLElement | null, headings: readonly OutlineHeading[]) {
  const [state, setState] = useState({ progress: 0, active: -1, scrolled: false });
  useEffect(() => {
    if (!body) return;
    let frame = 0;
    const measure = () => {
      frame = 0;
      const box = body.getBoundingClientRect();
      const span = Math.max(box.height - window.innerHeight * .6, 1);
      const progress = Math.min(Math.max(-box.top / span, 0), 1);
      let active = -1;
      headings.forEach(({ element }, index) => { if (element.getBoundingClientRect().top < 140) active = index; });
      setState(previous => previous.progress === progress && previous.active === active && previous.scrolled === box.top < 0
        ? previous : { progress, active, scrolled: box.top < 0 });
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(measure); };
    measure();
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    return () => {
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [body, headings]);
  return state;
}

function remainingLabel(minutes: number, progress: number): string {
  if (progress >= .98) return "已读到结尾";
  return `剩余约 ${Math.max(1, Math.ceil(minutes * (1 - progress)))} 分钟`;
}

function jump(element: HTMLElement) {
  element.scrollIntoView({ block: "start", behavior: "smooth" });
}

function TocList({ headings, active, onPick }: { headings: readonly OutlineHeading[]; active: number; onPick?: () => void }) {
  return <ol className="toc-list">
    {headings.map((heading, index) => <li key={index} className={heading.level === 3 ? "toc-sub" : undefined}>
      <button aria-current={index === active ? "location" : undefined} onClick={() => { jump(heading.element); onPick?.(); }}>{heading.text}</button>
    </li>)}
  </ol>;
}

export function ReaderToc({ headings, active, progress, minutes }: {
  headings: readonly OutlineHeading[]; active: number; progress: number; minutes: number;
}) {
  return <nav className="reader-toc" aria-label="本页目录">
    <div className="toc-progress">
      <div className="toc-progress-track"><span style={{ width: `${Math.round(progress * 100)}%` }} /></div>
      <p className="meta">{Math.round(progress * 100)}% · {remainingLabel(minutes, progress)}</p>
    </div>
    {headings.length > 0 && <>
      <p className="toc-title">目录</p>
      <TocList headings={headings} active={active} />
    </>}
  </nav>;
}

export function ReaderDock({ headings, active, progress, minutes, visible, isRead, canFinish, onFinish, onMarkRead }: {
  headings: readonly OutlineHeading[]; active: number; progress: number; minutes: number; visible: boolean;
  isRead: boolean; canFinish: boolean; onFinish: () => void; onMarkRead?: () => void;
}) {
  const [tocOpen, setTocOpen] = useState(false);
  return <>
    <div className="reader-progress" aria-hidden="true"><span style={{ transform: `scaleX(${progress})` }} /></div>
    <div className={"reader-dock" + (visible ? " visible" : "")} role="region" aria-label="阅读进度">
      {headings.length > 0 && <div className="dock-toc">
        <button className="quiet" aria-expanded={tocOpen} onClick={() => setTocOpen(!tocOpen)}>目录</button>
        {tocOpen && <div className="dock-toc-panel"><TocList headings={headings} active={active} onPick={() => setTocOpen(false)} /></div>}
      </div>}
      <span className="dock-status">{Math.round(progress * 100)}% · {remainingLabel(minutes, progress)}</span>
      {isRead ? <span className="dock-done tone-good">已读</span>
        : <>
          {canFinish && <button className={progress >= .6 ? "button" : "button secondary"} onClick={onFinish}>读完了，存下结论</button>}
          {onMarkRead && <button className="button secondary" onClick={onMarkRead}>仅标已读</button>}
        </>}
    </div>
  </>;
}
