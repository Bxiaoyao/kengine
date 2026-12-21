import type { CurriculumNode } from "../db/index.js";
import { canCompleteNode } from "../db/roadmap.js";

/** The earliest unfinished node whose prerequisites are already mastered. */
export function selectDailyNode(nodes: readonly CurriculumNode[]): CurriculumNode | undefined {
  return nodes.find((node) => node.status !== "mastered" && canCompleteNode(node, nodes));
}
