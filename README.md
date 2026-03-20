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

## Quality

```bash
npm run check
npm test
```

## Local smoke test

Start service first, then:

```bash
GITHUB_WEBHOOK_SECRET=... npm run smoke:github
```

## Current behavior (MVP)

- 白名单默认：仅 `onevcat`
- 无权限默认：静默拒绝（仅日志）
- reaction 默认开启（👀 处理中；🚀 全部完成；😕 失败）
- 最终评论由各 agent 自己回写（MeowHook 本身不发业务评论）
- 可选 mention polling 模式（通过 GitHub notifications 轮询 `reason=mention`）
