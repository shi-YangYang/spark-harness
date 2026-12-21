# Decision 057 · 图下汇总与公开价估算
## Context
用户希望看见参考成本、请求数、真实消耗和缓存命中率，但不希望恢复明细或新增顶部四卡。
## Decision
新增一块图下汇总，随当天、近七天、近三十天、全部切换。实际消耗显示含缓存读取的精确整数。命中率按总读取量占全部输入的比例计算。
美元估算使用 [OpenRouter 模型目录的基础价格](https://openrouter.ai/docs/guides/overview/models)，读取[完整公开目录](https://openrouter.ai/docs/api/api-reference/models/list-all-models-and-their-properties)后在本机匹配。离线使用现有内置价。只读取公开价格，不上传用量、模型名、密钥或账号，禁止自动请求模型。
## Reason
参考价不是订阅扣费。公开价中每 Token 和每次请求的单位不同，缺少有效价格也不表示免费。明确区分估算范围，避免少算后误导。
## Alternatives
不把读取缓存再扣一次，不平均各个模型的命中率，不查询用户的供应商账单。
## Consequences
只补回 Spec 041 之后用户指定的汇总信息。按当前基础价估算选定期间，不还原历史费率、动态折扣和具体账户账单；未匹配模型须有标记。既有本机数据、手机投影和明细移除约束不变。
