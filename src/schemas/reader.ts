import { z } from "zod";

const shortText = z.string().trim().min(1).max(240);
const prose = z.string().trim().min(1).max(1_000);
const sourceExcerpt = z.string().min(1).max(1_500).refine((value) => value.trim().length > 0, "正文片段不能为空");
const identifier = z.string().regex(/^[\p{L}\p{N}][\p{L}\p{N}_.-]{0,63}$/u, "ID 必须由字母、数字、下划线、连字符或点组成");
const percentage = z.number().min(0).max(100);

function hasUnique<T>(entries: readonly T[], key: (entry: T) => string): boolean {
  return new Set(entries.map(key)).size === entries.length;
}

export const readerAnnotationSchema = z.strictObject({
  id: identifier,
  quote: sourceExcerpt,
  title: shortText,
  explain: prose,
  action: prose,
});

export const readerAnnotationsSchema = z.array(readerAnnotationSchema).min(2).max(3)
  .refine((entries) => hasUnique(entries, ({ id }) => id), "批注 ID 必须唯一")
  .refine((entries) => hasUnique(entries, ({ quote }) => quote.trim()), "批注原文片段必须不同");

const exhibitHeader = { eyebrow: shortText, title: shortText };
const comparisonMode = z.strictObject({
  id: identifier,
  label: shortText,
  snippet: sourceExcerpt,
  verdict: prose,
  tone: z.enum(["neutral", "good", "risk"]),
});
const check = z.strictObject({ id: identifier, label: shortText, riskHint: prose, defaultChecked: z.boolean() });
const metricRow = z.strictObject({
  metric: shortText,
  beforeLabel: shortText,
  afterLabel: shortText,
  beforePct: percentage,
  afterPct: percentage,
});

export const interactiveExhibitSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    ...exhibitHeader,
    kind: z.literal("comparison_toggle"),
    modes: z.array(comparisonMode).length(2)
      .refine((modes) => hasUnique(modes, ({ id }) => id), "对比模式 ID 必须唯一")
      .refine((modes) => hasUnique(modes, ({ snippet }) => snippet.trim()), "对比片段必须不同"),
  }),
  z.strictObject({
    ...exhibitHeader,
    kind: z.literal("checklist_simulator"),
    checks: z.array(check).min(2).max(8).refine((entries) => hasUnique(entries, ({ id }) => id), "自检项 ID 必须唯一"),
    passMessage: prose,
  }),
  z.strictObject({
    ...exhibitHeader,
    kind: z.literal("metric_breakdown"),
    rows: z.array(metricRow).min(1).max(6).refine((rows) => hasUnique(rows, ({ metric }) => metric), "量化指标必须唯一"),
    takeaway: prose,
  }),
]);

const quizOptionId = z.enum(["A", "B", "C"]);
export const comprehensionQuizSchema = z.strictObject({
  prompt: prose,
  options: z.array(z.strictObject({ id: quizOptionId, text: prose, feedback: prose })).length(3)
    .refine((options) => hasUnique(options, ({ id }) => id), "检验题须有 A、B、C 三个不同选项")
    .refine((options) => hasUnique(options, ({ text }) => text), "检验题选项文案必须不同"),
  correctId: quizOptionId,
});

export type ReaderAnnotation = z.infer<typeof readerAnnotationSchema>;
export type InteractiveExhibit = z.infer<typeof interactiveExhibitSchema>;
export type ComprehensionQuiz = z.infer<typeof comprehensionQuizSchema>;
