import type { StudyCitation } from "../types/api";

export function StudyAnswer({ answer, citations, onCitation }: {
  answer: string; citations: StudyCitation[]; onCitation: (citation: StudyCitation) => void;
}) {
  const byIndex = new Map(citations.map((citation) => [String(citation.index), citation]));
  return <p className="study-answer">{answer.split(/(\[\d+\])/u).map((part, index) => {
    const citation = byIndex.get(part.slice(1, -1));
    if (!citation || !/^\[\d+\]$/u.test(part)) return part;
    return <button key={index} className="citation metric" type="button"
      aria-label={"出处 " + citation.index + " " + citation.title} title={citation.title} onClick={() => onCitation(citation)}>{part}</button>;
  })}</p>;
}
