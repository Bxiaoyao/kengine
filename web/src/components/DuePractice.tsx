import { useState, type FormEvent } from "react";
import { api } from "../api/client";
import type { TodayDiscovery } from "../types/api";
import { Dialog } from "./Dialog";

function key(prefix: string): string {
  return `${prefix}-${crypto.randomUUID()}`;
}

type DueItem =
  | { kind: "RECALL"; id: string; title: string; meta: string; item: NonNullable<TodayDiscovery["due_recalls"]>[number] }
  | { kind: "RETEST"; id: string; title: string; meta: string; item: TodayDiscovery["due_retests"][number] };

export function DuePractice({ today, onToday, notify }: {
  today: TodayDiscovery; onToday: (today: TodayDiscovery) => void; notify: (message: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<DueItem | null>(null);
  const items: DueItem[] = [
    ...(today.due_recalls ?? []).map((item) => ({ kind: "RECALL" as const, id: item.discovery.id, title: item.prompt, meta: "次日回忆", item })),
    ...today.due_retests.map((item) => ({ kind: "RETEST" as const, id: item.discovery.id, title: item.discovery.retest.prompt, meta: "七天后的换题", item })),
  ];

  async function followUp(discoveryId: string, version: number, kind: "RECALL" | "RETEST", action: "defer" | "cancel") {
    setBusy(true);
    try {
      const result = await api.practiceFollowup({ discoveryId, version, kind, action });
      onToday(result.today);
      setOpen(null);
      notify(action === "defer" ? "已改到明天。到期安排不会堆成必做任务。" : "已取消这项练习。");
    } catch (error) { notify((error as Error).message); }
    finally { setBusy(false); }
  }

  async function submitRecall(event: FormEvent<HTMLFormElement>, item: NonNullable<TodayDiscovery["due_recalls"]>[number]) {
    event.preventDefault();
    const firstAnswer = String(new FormData(event.currentTarget).get("recall") ?? "").trim();
    if (!firstAnswer) return;
    setBusy(true);
    try {
      const result = await api.practiceAttempt({
        idempotencyKey: key("recall"),
        discoveryId: item.discovery.id,
        version: item.discovery.version,
        kind: "RECALL",
        firstAnswer,
      });
      onToday(result.today);
      setOpen(null);
      notify("已保存次日回忆。这不会完成路线节点。");
    } catch (error) { notify((error as Error).message); }
    finally { setBusy(false); }
  }

  async function submitRetest(event: FormEvent<HTMLFormElement>, item: TodayDiscovery["due_retests"][number]) {
    event.preventDefault();
    const firstAnswer = String(new FormData(event.currentTarget).get("retest") ?? "").trim();
    if (!firstAnswer) return;
    setBusy(true);
    try {
      const result = await api.practiceAttempt({
        idempotencyKey: key("retest"),
        discoveryId: item.discovery.id,
        version: item.discovery.version,
        kind: "RETEST",
        firstAnswer,
      });
      onToday(result.today);
      setOpen(null);
      notify("已保存这次换题答案。请对照验收要点自行判断。");
    } catch (error) { notify((error as Error).message); }
    finally { setBusy(false); }
  }

  return <>
    <div className="list due-list">
      {items.map((entry) => <div className="line-row due-row" key={`${entry.kind}-${entry.id}`}>
        <div className="stack tight">
          <p className="meta">{entry.meta}</p>
          <h3>{entry.title}</h3>
          <span className="meta">今天可练</span>
        </div>
        <div className="actions">
          <button className="quiet" disabled={busy} onClick={() => void followUp(entry.id, entry.item.discovery.version, entry.kind, "defer")}>明天再做</button>
          <button className="button secondary" disabled={busy} onClick={() => setOpen(entry)}>开始复习</button>
        </div>
      </div>)}
    </div>
    {(today.practice_waiting ?? 0) > 0 && <p className="meta">还有 {today.practice_waiting} 项到期练习留到之后，今天最多先做两项。</p>}
    {open?.kind === "RECALL" && <Dialog title="换个场景试试" onClose={() => setOpen(null)}>
      <p className="tag">{open.meta}</p>
      <h3>{open.title}</h3>
      <p className="meta">先不看原文，用自己的话讲一次。讲完再决定要不要继续。</p>
      <form className="form-stack" onSubmit={(event) => void submitRecall(event, open.item)}>
        <textarea name="recall" rows={4} maxLength={4000} required placeholder="合上材料后，你现在会怎么说" />
        <div className="actions">
          <button className="quiet" type="button" disabled={busy} onClick={() => void followUp(open.id, open.item.discovery.version, "RECALL", "cancel")}>取消这项</button>
          <button className="button" disabled={busy}>保存回忆</button>
        </div>
      </form>
    </Dialog>}
    {open?.kind === "RETEST" && <Dialog title="换个场景试试" onClose={() => setOpen(null)}>
      <p className="tag">{open.meta}</p>
      <h3>{open.title}</h3>
      <p className="meta">先写下理由，再对照要点。概念名称不必背出。</p>
      <form className="form-stack" onSubmit={(event) => void submitRetest(event, open.item)}>
        <textarea name="retest" rows={4} maxLength={4000} required placeholder="先写下你的判断" />
        <details>
          <summary>答完再看验收要点</summary>
          <ol>{open.item.discovery.retest.criteria.map((criterion) => <li key={criterion}>{criterion}</li>)}</ol>
        </details>
        <div className="actions">
          <button className="quiet" type="button" disabled={busy} onClick={() => void followUp(open.id, open.item.discovery.version, "RETEST", "cancel")}>取消这项</button>
          <button className="button" disabled={busy}>提交复测答案</button>
        </div>
      </form>
    </Dialog>}
  </>;
}
