# MeowHook

MeowHook 是一个可扩展的事件驱动 Agent 网关：

> 任意事件源（Webhook） → 统一路由/最小解析 → OpenClaw 执行 → 回写到原平台

当前 MVP 只实现 GitHub 评论触发。

## Dev

```bash
cp .env.example .env
npm install
npm run dev
```

### Endpoint

- `POST /webhooks/github`
- `GET /healthz`

## Current behavior (MVP)

- 白名单默认：仅 `onevcat`
- 无权限默认：静默拒绝（仅日志）
- reaction 能力保留但默认关闭
- 最终评论由各 agent 自己回写（MeowHook 本身不发业务评论）
