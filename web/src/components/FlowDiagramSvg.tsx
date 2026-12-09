import { useId } from "react";
import { parseFlowchart, type FlowModel } from "../../../src/report/flow-model.js";
import type { Item } from "../types/api";

function flowSteps(item: Item): string[] {
  if (item.item_type === "TUTORIAL") return item.payload.actionable_steps.map(({ action }) => action);
  if (item.item_type === "CASE_STUDY") return item.payload.workflow_steps.map(({ phase, detail }) => phase + " · " + detail);
  return [];
}

function lines(value: string): string[] {
  const text = [...value];
  const result: string[] = [];
  for (let index = 0; index < text.length; index += 20) result.push(text.slice(index, index + 20).join(""));
  return result;
}

function stepsDiagram(item: Item) {
  const steps = flowSteps(item);
  if (steps.length === 0) {
    const topics = item.item_type === "BLOG" ? item.payload.applicable_scenarios : [];
    return <div className="diagram-thesis">
      <p className="section-label">核心论点</p>
      <p>{item.item_type === "BLOG" && item.payload.core_thesis}</p>
      {topics.length > 0 && <ul>{topics.map((topic, i) => <li key={i}>{topic}</li>)}</ul>}
    </div>;
  }
  let top = 10;
  const boxes = steps.map((step) => {
    const label = lines(step);
    const height = Math.max(36, label.length * 15 + 21);
    const box = { top, label, height };
    top += height + 28;
    return box;
  });
  return <figure className="reader-flow">
    <svg viewBox={"0 0 304 " + (top - 18)} role="img" aria-label="按执行顺序展示操作">
      {boxes.map(({ top, label, height }, index) => <g key={index}>
        {index > 0 && <path d={["M", 152, top - 28, "v", 25, "m", -4, -5, "l", 4, 5, 4, -5].join(" ")} className="diagram-line" />}
        <rect x="9" y={top} width="286" height={height} rx="4" />
        <text x="20" y={top + 24}>{label.map((line, number) => <tspan key={number} x="20" dy={number === 0 ? 0 : 15}>{line}</tspan>)}</text>
      </g>)}
    </svg>
  </figure>;
}

function BranchDiagram({ graph }: { graph: FlowModel }) {
  const arrow = useId();
  const ranks = new Map<number, FlowModel["nodes"]>();
  for (const node of graph.nodes) ranks.set(node.level, [...(ranks.get(node.level) ?? []), node]);
  const width = 180 * Math.max(...[...ranks.values()].map(rank => rank.length));
  const layout = new Map([...ranks].flatMap(([level, nodes]) => nodes.map(({ id, name }, index) => [
    id, { name, x: width / 2 - nodes.length * 90 + index * 180 + 14, y: level * 100 + 12 },
  ] as const)));
  return <figure className="reader-flow flow-scroll">
    <svg viewBox={"0 0 " + width + " " + (ranks.size * 100 - 20)} role="img" aria-label="已入库案例的分支流程图">
      <defs><marker id={arrow} markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto">
        <path d="M 0 0 L 6 3 L 0 6 z" fill="var(--forest)" />
      </marker></defs>
      {graph.edges.map(({ from, to, label }, index) => {
        const start = layout.get(from)!, finish = layout.get(to)!;
        const x = start.x + 76, y = start.y + 52, toX = finish.x + 76, toY = finish.y - 1;
        return <g key={index}>
          <path className="diagram-line" markerEnd={"url(#" + arrow + ")"} d={"M " + x + " " + y + " C " + x + " " + (y + 18) + ", " + toX + " " + (toY - 18) + ", " + toX + " " + toY} />
          {label && <text x={(x + toX) / 2} y={(y + toY) / 2} textAnchor="middle">{label.slice(0, 18)}<title>{label}</title></text>}
        </g>;
      })}
      {[...layout].map(([id, box]) => <g key={id}>
        <title>{box.name}</title>
        <rect x={box.x} y={box.y} width="152" height="52" rx="4" />
        <text x={box.x + 76} y={box.y + 30} textAnchor="middle">{box.name.length > 12 ? box.name.slice(0, 12) + "…" : box.name}</text>
      </g>)}
    </svg>
  </figure>;
}

function ReaderRadar({ scores }: { scores: Item["scores"] }) {
  const metrics = [
    { name: "实操细节", score: scores.specificity, x: 0, y: -1, anchor: "middle", labelY: 13 },
    { name: "认知增量", score: scores.novelty, x: 1, y: 0, anchor: "end", labelY: 0 },
    { name: "时效性", score: scores.timeliness, x: 0, y: 1, anchor: "middle", labelY: -7 },
    { name: "非推广性", score: scores.anti_ad, x: -1, y: 0, anchor: "start", labelY: 0 },
  ] as const;
  const polygon = (value: (metric: typeof metrics[number]) => number) => metrics.map(metric =>
    [140 + metric.x * value(metric), 80 + metric.y * value(metric)].join(",")).join(" ");
  return <figure className="reader-radar">
    <svg role="img" aria-label={metrics.map(metric => metric.name + " " + metric.score + " 分").join("，")} viewBox="0 0 280 160">
      {[15, 30, 45, 60].map(level => <polygon className="reader-radar-grid" key={level} points={polygon(() => level)} />)}
      <polygon className="reader-radar-area" points={polygon(metric => metric.score * 6)} />
      {metrics.map(metric => <text key={metric.name} x={140 + metric.x * 133} y={80 + metric.y * 78 + metric.labelY}
        textAnchor={metric.anchor}>{metric.name}</text>)}
    </svg>
  </figure>;
}

export function FlowDiagramSvg({ item }: { item: Item }) {
  const mermaid = item.item_type === "CASE_STUDY" ? item.payload.mermaid_diagram : undefined;
  const graph = mermaid ? parseFlowchart(mermaid) : undefined;
  return <>
    <ReaderRadar scores={item.scores} />
    {graph ? <BranchDiagram graph={graph} /> : stepsDiagram(item)}
  </>;
}
