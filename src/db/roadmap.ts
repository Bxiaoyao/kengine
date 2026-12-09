import type { CurriculumNode } from './types.js';

export function unmetPrerequisites(node: CurriculumNode, nodes: readonly CurriculumNode[]): string[] {
  const sameTopic = nodes.filter((candidate) => candidate.topic_id === node.topic_id);
  return node.prerequisite_ids.filter((reference) => {
    const prerequisite = sameTopic.find(({ id }) => id === reference)
      ?? sameTopic.find(({ code }) => code === reference);
    return prerequisite?.status !== 'mastered';
  });
}

export function canCompleteNode(node: CurriculumNode, nodes: readonly CurriculumNode[]): boolean {
  if (node.status === 'mastered') return true;
  if (node.status === 'locked' && node.prerequisite_ids.length === 0) return false;
  return unmetPrerequisites(node, nodes).length === 0;
}
