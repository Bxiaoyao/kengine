import type { CaseStudyPayload, Scores } from "../schemas/index.js";
import { escapeHtml, formatNumber } from "./html.js";
import { parseFlowchart, type FlowModel, type FlowNode } from "./flow-model.js";

const axes = [
  { key: "specificity", name: "实操细节", x: 130, y: 16, dx: 0, dy: -1, align: "middle" },
  { key: "novelty", name: "认知增量", x: 258, y: 103, dx: 1, dy: 0, align: "end" },
  { key: "timeliness", name: "时效性", x: 130, y: 192, dx: 0, dy: 1, align: "middle" },
  { key: "anti_ad", name: "客观性", x: 2, y: 103, dx: -1, dy: 0, align: "start" },
] as const;

export function scoreDimensions(scores: Scores): string {
  return `<dl class="score-list" aria-label="L3 四维评分">${axes.map(({ key, name }) => `<div><dt>${name}</dt><dd>${formatNumber(scores[key])}</dd></div>`).join("")}</dl>`;
}

export function scoreRadar(scores: Scores): string {
  const points = (values: readonly number[]) => axes.map(({ dx, dy }, i) => {
    const value = values[i];
    const distance = Number.isFinite(value) ? Math.max(0, Math.min(value, 10)) * 6.3 : 0;
    return `${130 + dx * distance},${100 + dy * distance}`;
  }).join(" ");

  return `<figure class="radar">
    <svg role="img" aria-label="四维评分雷达图，满分十分" viewBox="0 0 260 200">
      ${[2.5, 5, 7.5, 10].map((level) => `<polygon class="radar-grid" points="${points([level, level, level, level])}"/>`).join("")}
      <path class="radar-grid" d="M 130 37 V 163 M 67 100 H 193"/>
      <polygon class="radar-value" points="${points(axes.map(({ key }) => scores[key]))}"/>
      ${axes.map(({ name, x, y, align }) => `<text x="${x}" y="${y}" text-anchor="${align}">${name}</text>`).join("")}
    </svg>
  </figure>`;
}

const boxWidth = 210;
const boxHeight = 68;

function graphSvg(graph: FlowModel): string {
  const ranks = new Map<number, FlowNode[]>();
  for (const node of graph.nodes) {
    const peers = ranks.get(node.level) ?? [];
    peers.push(node);
    ranks.set(node.level, peers);
  }
  const width = Math.max(340, ...[...ranks.values()].map((rank) => rank.length * 235 + 20));
  const height = ranks.size * 116 - 30;
  const positions = new Map<string, { x: number; y: number }>();
  for (const [level, rank] of ranks) {
    rank.forEach(({ id }, index) => {
      positions.set(id, { x: (width - rank.length * 235) / 2 + 12 + index * 235, y: 8 + level * 116 });
    });
  }
  const edges = graph.edges.map(({ from, to, label }) => {
    const start = positions.get(from)!;
    const end = positions.get(to)!;
    const x1 = start.x + boxWidth / 2;
    const x2 = end.x + boxWidth / 2;
    const y1 = start.y + boxHeight;
    const y2 = end.y - 1;
    const labelText = label ? [...label].slice(0, 18).join("") + ([...label].length > 18 ? "…" : "") : "";
    const labelX = (x1 + x2) / 2;
    const labelY = (y1 + y2) / 2 - 4;
    return `<path d="M ${x1},${y1} C ${x1},${y1 + 20} ${x2},${y2 - 20} ${x2},${y2}"/>
      <path d="M ${x2 - 5},${y2 - 7} L ${x2},${y2} L ${x2 + 5},${y2 - 7}"/>
      ${labelText ? `<text class="flow-edge-label" x="${labelX}" y="${labelY}" text-anchor="middle">${escapeHtml(labelText)}</text>` : ""}`;
  });
  const boxes = graph.nodes.map(({ id, name }) => {
    const { x, y } = positions.get(id)!;
    const characters = [...name];
    const visible = characters.length > 36 ? [...characters.slice(0, 35), "…"] : characters;
    const rows: string[] = [];
    for (let i = 0; i < visible.length; i += 12) rows.push(visible.slice(i, i + 12).join(""));
    const start = y + boxHeight / 2 + 5 - (rows.length - 1) * 9;
    return `<g><title>${escapeHtml(name)}</title><rect x="${x}" y="${y}" width="${boxWidth}" height="${boxHeight}" rx="10"/>
      <text x="${x + boxWidth / 2}" y="${start}" text-anchor="middle">
        ${rows.map((row, i) => `<tspan x="${x + boxWidth / 2}" dy="${i === 0 ? 0 : 18}">${escapeHtml(row)}</tspan>`).join("")}
      </text></g>`;
  });
  const title = graph.edges.map(({ from, to, label }) => `${graph.nodes.find(({ id }) => id === from)?.name} → ${graph.nodes.find(({ id }) => id === to)?.name}${label ? `（${label}）` : ""}`).join("；");
  return `<div class="graph-scroll" tabindex="0" aria-label="工作流程图"><svg class="flow-graph" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeHtml(title)}">
    <g class="flow-edges">${edges.join("")}</g><g class="flow-nodes">${boxes.join("")}</g>
  </svg></div>`;
}

export function workflowDiagram(payload: CaseStudyPayload): string {
  const source = payload.mermaid_diagram;
  const graph = source ? parseFlowchart(source) : undefined;
  const fallback = `<ol class="flow-steps" aria-label="按顺序执行的流程">${payload.workflow_steps
    .map(({ phase }) => `<li>${escapeHtml(phase)}</li>`).join("")}</ol>`;
  const original = source && !graph ? `<details><summary>查看流程图原文</summary><pre>${escapeHtml(source.slice(0, 8_000))}</pre></details>` : "";
  return `<figure class="workflow"><figcaption>工作流程</figcaption>${graph ? graphSvg(graph) : fallback}${original}</figure>`;
}
