import { useId, useRef, useState, type PointerEvent } from "react";
import type { MapNode } from "../types/api";

const width = 168;
const height = 72;
const xRatio = .78;
const nodeStatus = { locked: "待解锁", active: "学习中", mastered: "已点亮" };
interface Trace { id: string; pointer: number; x: number; y: number; fromX: number; fromY: number; moved: boolean }
interface Point { x: number; y: number }
const point = (node: MapNode): Point => ({ x: node.pos_x ?? 32, y: node.pos_y ?? 32 });

export function SpatialMapCanvas({ nodes, edges, selected, onSelect, onMove }: {
  nodes: MapNode[]; edges: { from: string; to: string }[]; selected: string | undefined;
  onSelect: (id: string) => void; onMove: (id: string, x: number, y: number) => Promise<void>;
}) {
  const dots = useId();
  const drag = useRef<Trace | null>(null);
  const suppressClick = useRef(false);
  const saving = useRef(false);
  const [draft, setDraft] = useState<({ id: string } & Point) | null>(null);
  const originX = Math.min(0, ...nodes.map(node => point(node).x - 16));
  const originY = Math.min(0, ...nodes.map(node => point(node).y - 16));
  const positions = new Map(nodes.map(node => {
    const value = draft?.id === node.id ? draft : point(node);
    return [node.id, { x: (value.x - originX) * xRatio, y: value.y - originY }];
  }));
  const canvasWidth = Math.max(820, ...[...positions.values()].map(({ x }) => x + width + 24));
  const canvasHeight = Math.max(340, ...[...positions.values()].map(({ y }) => y + height + 30));

  function start(event: PointerEvent<HTMLButtonElement>, node: MapNode) {
    if (event.button !== 0 || !event.isPrimary || saving.current) return;
    const start = point(node);
    drag.current = { id: node.id, pointer: event.pointerId, x: start.x, y: start.y, fromX: event.clientX, fromY: event.clientY, moved: false };
    suppressClick.current = false;
    event.currentTarget.setPointerCapture(event.pointerId);
  }
  function position(event: PointerEvent<HTMLButtonElement>, trace: Trace): Point {
    return {
      x: Math.round(Math.max(originX, Math.min(100_000, trace.x + (event.clientX - trace.fromX) / xRatio))),
      y: Math.round(Math.max(originY, Math.min(100_000, trace.y + event.clientY - trace.fromY))),
    };
  }
  function moving(event: PointerEvent<HTMLButtonElement>) {
    const trace = drag.current;
    if (trace?.pointer !== event.pointerId) return;
    trace.moved ||= Math.abs(event.clientX - trace.fromX) + Math.abs(event.clientY - trace.fromY) > 4;
    if (trace.moved) setDraft({ id: trace.id, ...position(event, trace) });
  }
  function end(event: PointerEvent<HTMLButtonElement>, cancelled = false) {
    const trace = drag.current;
    if (trace?.pointer !== event.pointerId) return;
    drag.current = null;
    if (cancelled || !trace.moved) { setDraft(null); return; }
    suppressClick.current = true;
    saving.current = true;
    const { x, y } = position(event, trace);
    setDraft({ id: trace.id, x, y });
    void onMove(trace.id, x, y).finally(() => { saving.current = false; setDraft(null); });
  }
  return <div className="map-scroll" tabIndex={0} aria-label="可滚动的知识图谱">
    <div className="map-plane" style={{ width: canvasWidth, height: canvasHeight }}>
      <svg className="map-edges" width={canvasWidth} height={canvasHeight} aria-hidden="true">
        <defs><pattern id={dots} width="14" height="14" patternUnits="userSpaceOnUse">
          <circle cx="2" cy="2" r="1" fill="var(--hairline)" />
        </pattern></defs>
        <rect width="100%" height="100%" fill={"url(#" + dots + ")"} />
        {edges.map(({ from, to }) => {
          const source = positions.get(from), target = positions.get(to);
          if (!source || !target) return null;
          const left = source.x + width, right = target.x, sy = source.y + height / 2, ty = target.y + height / 2;
          const curve = Math.max(21, Math.abs(right - left) / 2);
          return <path key={from + ">" + to} d={"M " + left + " " + sy + " C " + (left + curve) + " " + sy + ", " + (right - curve) + " " + ty + ", " + right + " " + ty} />;
        })}
      </svg>
      {nodes.map(node => {
        const pos = positions.get(node.id)!;
        const note = node.node_kind === "NOTE";
        return <button type="button" key={node.id} className={"map-node " + (note ? "map-note" : node.status)}
          aria-pressed={node.id === selected} title={node.title} style={{ left: pos.x, top: pos.y, width, minHeight: height }}
          onPointerDown={event => start(event, node)} onPointerMove={moving} onPointerUp={event => end(event)}
          onPointerCancel={event => end(event, true)} onLostPointerCapture={event => end(event, true)}
          onClick={() => { if (!suppressClick.current) onSelect(node.id); suppressClick.current = false; }}>
          <span className="meta map-node-label"><span className="metric">{node.stage}</span> · {note ? "便签" : nodeStatus[node.status]}</span>
          <strong>{node.title}</strong>
        </button>;
      })}
    </div>
  </div>;
}
