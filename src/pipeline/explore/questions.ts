import type { KnowledgeItem, ManagedTopic, Repository } from "../../db/index.js";

export interface QuestionHit {
  item_id: string;
  topic_id: string;
  topic_name: string;
  title: string;
  quote: string;
  source_url: string;
  score?: number;
}

export interface QuestionAnswer {
  question: string;
  hits: QuestionHit[];
  missing: string | null;
  used_model: false;
}

function terms(question: string): string[] {
  const parts = [...new Set(question.toLowerCase().split(/[^\p{L}\p{N}]+/u).map((part) => part.trim()).filter((part) => part.length >= 2))];
  const grams: string[] = [];
  for (const part of parts) {
    if (/^[\p{Script=Han}]+$/u.test(part) && part.length > 2) {
      for (let index = 0; index < part.length - 1; index += 1) grams.push(part.slice(index, index + 2));
    }
  }
  return [...new Set([...parts, ...grams])];
}

function snippetAround(text: string, term: string): string | undefined {
  const index = text.toLowerCase().indexOf(term);
  if (index < 0) return undefined;
  return text.slice(Math.max(0, index - 36), Math.min(text.length, index + term.length + 72)).trim();
}

function itemBody(repo: Repository, item: KnowledgeItem): string {
  const attempt = repo.getRawAttempt(item.raw_attempt_id);
  const source = attempt?.raw_markdown?.trim() ? attempt : repo.getRawDocument(item.raw_doc_id);
  return source?.raw_markdown ?? "";
}

export function answerLocalQuestion(
  repo: Repository,
  question: string,
  topicIds?: readonly string[],
): QuestionAnswer {
  const allowed = new Set(
    repo.listTopics().filter((topic) => !topicIds?.length || topicIds.includes(topic.id)).map((topic) => topic.id),
  );
  const topics = new Map(repo.listTopics().map((topic) => [topic.id, topic]));
  const query = terms(question);
  const hits: QuestionHit[] = [];
  for (const topicId of allowed) {
    const topic = topics.get(topicId);
    if (!topic) continue;
    for (const item of repo.listTopicItems(topicId)) {
      const body = itemBody(repo, item);
      const haystacks = [
        ...item.evidence_quotes,
        body,
        ...item.candidate_claims,
        item.knowledge_delta,
        item.one_line_summary,
        item.title,
      ];
      const matchedTerms = query.filter((term) => haystacks.some((text) => text.toLowerCase().includes(term)));
      if (!matchedTerms.length) continue;
      const ranked = [...matchedTerms].sort((left, right) => right.length - left.length);
      const quote = ranked.flatMap((term) => item.evidence_quotes.filter((entry) => entry.toLowerCase().includes(term)))[0]
        ?? ranked.flatMap((term) => [body, item.one_line_summary, item.knowledge_delta, item.title].flatMap((text) => {
          const snippet = snippetAround(text, term);
          return snippet ? [snippet] : [];
        }))[0];
      if (!quote) continue;
      hits.push({
        item_id: item.id,
        topic_id: topic.id,
        topic_name: topic.name,
        title: item.title,
        quote,
        source_url: item.source_url,
        score: matchedTerms.reduce((sum, term) => sum + term.length, 0),
      });
    }
  }
  hits.sort((left, right) => (right.score ?? 0) - (left.score ?? 0) || left.title.localeCompare(right.title, "zh") || left.item_id.localeCompare(right.item_id));
  return {
    question,
    hits: hits.slice(0, 8).map(({ score: _score, ...hit }) => hit),
    missing: hits.length ? null : "本地资料里还没有能直接支撑这个问题的原句。可以换个问法、贴一段材料，或先把问题留下来。",
    used_model: false,
  };
}

export function allowedTopics(topics: readonly ManagedTopic[], requested?: readonly string[]): ManagedTopic[] {
  return topics.filter((topic) => !topic.archived_at && (!requested?.length || requested.includes(topic.id)));
}
