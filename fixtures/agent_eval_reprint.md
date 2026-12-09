# LangSmith Dataset + Offline Eval：pass@k / pass^k 对照实验

背景：TypeScript ReAct Agent（搜索 + 计算器 + 本地文件写入工具）。对齐全「评测集与评分器」交付：20 条真实任务、执行式校验、pass@k 与 pass^k 对照。

## 环境

- Node 20、`langsmith` SDK 0.2.x
- 被测模型 `deepseek-chat`，裁判模型 `gpt-4.1-mini`（分离）
- Dataset：`agent-tool-use-golden-v1`，20 条真实任务（12 单工具 / 8 多工具）
- 工作目录沙箱：`./sandbox/eval-runs/<case_id>/`

## 执行式校验（不只看最终文本）

每条任务在文本答案之外，还必须通过状态检查：

1. 若工具应写文件：断言 `sandbox/.../result.json` 存在且 `status=ok`
2. 若工具应写库：断言 SQLite `eval_results` 表出现对应 `case_id` 行
3. 文本与 `reference_output` 语义一致只作为加分项，不能替代状态检查

## 可执行步骤

1. 创建 LangSmith dataset，字段含 `input`、`reference_output`、`metadata.tool_names`、`metadata.expect_file`
2. Offline experiment：逐条跑 agent，写入 run，记录 `latency_ms`、`prompt_tokens`
3. 评分器先跑执行式校验，再跑文本 rubric
4. 同条任务采样 k=3：计算 **pass@3**（至少一次全过）与 **pass^3**（三次全过）
5. 针对失败样本改 prompt（补工具选择与落盘约束），同一 dataset 复跑

## 量化结果

- 迭代前：文本口径通过率 58%（11/20）；执行式校验通过率 45%（9/20）；pass@3 = 55%，pass^3 = 30%
- 迭代后：文本口径 71%（14/20）；执行式校验 65%（13/20）；pass@3 = 70%，pass^3 = 45%
- P50 延迟 4.2s → 4.0s；单任务成本 ¥0.021 → ¥0.023
- 结论：执行式校验比纯文本更严；prompt 迭代后 pass@k / pass^k 同步提升

## 避坑

- actor 与 judge 不要用同一模型
- 只看最终回复会高估；必须以文件/数据库状态做执行式校验
- golden set < 20 时，+10pp 可能是噪声
- Trace 必须带 `session_id` 才能按任务归因

> 转载说明：仅更换渠道，正文一致，用于 L1 验证。
