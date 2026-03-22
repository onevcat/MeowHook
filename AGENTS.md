# AGENTS.md

MeowHook 开发与运行约定（固定流程）。

## 1) 生产服务（稳定）

- 使用 **launchd** 常驻服务：`dev.onevcat.meowhook`
- 生产端口：`4310`
- 生产入口：`https://meow-hook.onev.dev`
- 健康检查：
  - `http://127.0.0.1:4310/healthz`
  - `https://meow-hook.onev.dev/healthz`

### 常用命令

```bash
# 构建并安装/更新 launchd
npm run build
./scripts/install-launchd.sh

# 重启服务
launchctl kickstart -k "gui/$(id -u)/dev.onevcat.meowhook"

# 查看状态
launchctl print "gui/$(id -u)/dev.onevcat.meowhook" | rg "state =|pid =|last exit code"

# 查看日志
tail -f ~/Library/Logs/meowhook.out.log ~/Library/Logs/meowhook.err.log
```

## 2) 开发调试（隔离）

- 开发模式固定使用 **4311**，避免和生产 4310 冲突。
- 不要在生产运行时直接 `npm run dev`（默认会抢 4310）。

### 本地开发命令

```bash
# 本地开发（固定 4311）
npm run dev:local

# 本地 smoke（打到 4311）
GITHUB_WEBHOOK_SECRET="$(cat ~/.openclaw/secrets/meowhook.key)" npm run smoke:local
```

## 3) GitHub Webhook / Polling 调试策略

- 常规开发：优先本地 4311 + smoke。
- 真实 webhook 联调：
  - 推荐临时切 dev 域名到 4311；
  - 或在短窗口内直连生产域，联调后立即恢复。
- Mention polling（可选）：
  - 打开 `GITHUB_MENTION_POLLING_ENABLED=true`
  - PAT 目录：`~/.openclaw/secrets/meowhook`
  - 文件命名：`onevtail.pat` / `onevpaw.pat` / `onevclaw.pat`
  - 轮询间隔：`GITHUB_MENTION_POLL_INTERVAL_SECONDS`（默认 30）

## 4) 反应（reaction）语义

- 👀：处理中（working）
- 🚀：全部 agent 完成
- 😕：失败（含无效触发）
- 🚫：无权限（仅 `denyMode=reaction`）

结束时（🚀/😕）必须移除 👀，避免并存。

## 5) 权限与触发约束

- 仅白名单用户可触发（当前 `onevcat`）。
- 多 agent 提及时并行执行。
- `@onevclaw` 固定映射到 `agentId=main`。

## 6) 私有仓权限自动补齐

当 agent 无私有仓权限且 owner 为 `onevcat` 时，使用：

```bash
/Users/onevcat/.openclaw/workspace/skills-shared/repo-access/scripts/ensure-repo-access.sh <owner/repo> <agent-login> push
```

脚本会自动：
1. 切到 `onevcat` 发邀请
2. 切到目标 agent 接受邀请
3. 验证权限
4. 切回原账号
