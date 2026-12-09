# Agent 评测复盘：20 条真实任务上的 pass@k / pass^k

我在 TS ReAct Agent（搜索、计算器、写文件）上做了离线评测，对齐「评测集 + 评分器」交付物。

设定：Node 20；LangSmith 0.2；被测 deepseek-chat，裁判单独 gpt-4.1-mini；数据集 agent-tool-use-golden-v1 共二十条；沙箱目录 `./sandbox/eval-runs/<case_id>/`。

执行式校验优先于文本：该写文件就要有 `result.json` 且 status=ok；该写库就要在 SQLite `eval_results` 找到 case_id；文本一致只是加分。

流程：建 dataset → offline experiment 记 latency_ms/prompt_tokens → 先状态检查再 rubric → k=3 算 pass@3 与 pass^3 → 改 prompt 后复跑。

数字：迭代前文本 58%、执行式 45%、pass@3=55%、pass^3=30%；迭代后文本 71%、执行式 65%、pass@3=70%、pass^3=45%。P50 从 4.2s 到 4.0s，成本 0.021→0.023 元。执行式校验更严，两口径分数要对照看。
