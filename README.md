# MeowHook

MeowHook 是一个可扩展的事件驱动 Agent 网关：

> 任意事件源（Webhook） → 统一路由/解析 → OpenClaw 执行 → 回写到原平台

目标是在不依赖 Discord 等聊天入口的前提下，直接通过业务平台能力（如 GitHub @mention、Linear 评论等）调用 OpenClaw 内的 agents 完成任务，并把结果回写到原平台。
