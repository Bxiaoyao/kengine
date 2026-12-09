export interface FlowNode { id: string; name: string; level: number }
interface FlowEdge { from: string; to: string; label?: string }
export interface FlowModel { nodes: FlowNode[]; edges: FlowEdge[] }

export function parseFlowchart(source: string): FlowModel | undefined {
  if (source.length > 6_000) return undefined;
  const lines = source.trim().replace(/^```mermaid\s*\n|\n```$/giu, "").split(/\r?\n/u)
    .map((line) => line.trim().replace(/;$/u, "")).filter(Boolean);
  const header = lines.shift();
  if (!header || !/^(?:flowchart|graph) (?:TD|TB|LR)$/iu.test(header) || lines.length > 30) return undefined;
  const nodes = new Map<string, FlowNode>();
  const edges: FlowEdge[] = [];
  for (const line of lines) {
    const sequence = line.split(/\s*-->\s*(?:\|([^|\n]{1,80})\|\s*)?/u);
    let previous: string | undefined;
    for (let index = 0; index < sequence.length; index += 2) {
      const match = /^([a-z_][a-z\d_-]{0,40})(?:\[([^\[\]]{1,200})\]|\(([^()]{1,200})\)|\{([^{}]{1,200})\})?$/iu.exec(sequence[index]);
      if (!match) return undefined;
      const id = match[1];
      const name = (match[2] ?? match[3] ?? match[4])?.replace(/^"(.*)"$/u, "$1").trim();
      const existing = nodes.get(id);
      if (!existing) nodes.set(id, { id, name: name || id, level: 0 });
      else if (name) existing.name = name;
      const label = sequence[index - 1]?.trim();
      if (previous && !edges.some((edge) => edge.from === previous && edge.to === id && edge.label === label)) {
        edges.push({ from: previous, to: id, label });
      }
      previous = id;
      if (nodes.size > 20 || edges.length > 24) return undefined;
    }
  }
  if (!edges.length) return undefined;
  const degrees = new Map<string, number>(Array.from(nodes.keys(), (id) => [id, 0]));
  for (const edge of edges) degrees.set(edge.to, (degrees.get(edge.to) ?? 0) + 1);
  const ordered = [...nodes.values()].filter(({ id }) => degrees.get(id) === 0);
  for (const node of ordered) {
    for (const edge of edges.filter(({ from }) => from === node.id)) {
      const next = nodes.get(edge.to)!;
      next.level = Math.max(next.level, node.level + 1);
      const left = (degrees.get(edge.to) ?? 0) - 1;
      degrees.set(edge.to, left);
      if (left === 0) ordered.push(next);
    }
  }
  if (ordered.length !== nodes.size) return undefined;
  return { nodes: ordered, edges };
}
