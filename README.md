# dsh-ctx-interceptor

接管 DSH 原生注入点的**改写层**：不关任何原生插件，原生上下文注入 / 记忆注入 / 摘要注入照常发生，本插件插在它们与模型之间，接收产物、按规则改写、再放行。

## 三个接收点

| 接收点 | 类型 | 拿到什么 | 能改什么 |
|---|---|---|---|
| `agent/pre-step`（prepend） | 消息级 | `decision.messages`：下游所有插件注入完的完整列表 | 按 `source.kind` 逐条 保留 / 替换 / 追加 / 丢弃 |
| `llm/stream` | 请求级 | `options`，摘要请求带 `purpose: 'compaction'` | 换掉末尾那条摘要指令 |
| `ctx.systemPrompt.section()` | 提示词级 | — | 叠加一段身份文本 |

改写发生在**决定阶段**：返回的 `messages` 才是最终落盘并发给模型的那份，所以改写合法、可回放，不是事后篡改日志。

## 设置页（推荐用法）

**设置 → 插件 → 上下文注入拦截器**。卡片会列出本会话观测到的每一个注入环节，每个环节三段：

| 段 | 内容 |
|---|---|
| ① 原始注入 | 本次观测到的**真实原文**，只读 |
| ② 我改成 | 可编辑的改写文本（切到「替换/追加」后可写） |
| ③ 生效结果 | 改写后模型实际会看到什么、字符数增减多少 |

每个环节还带一个**确定性标注**，说明同一插件环境下它会不会随会话变化：

| 标注 | 含义 | 典型环节 |
|---|---|---|
| 固定 | 每次会话内容一致 | （当前实测未出现） |
| 随工作区变 | 换工作目录或权限预设就变 | `runtime-context`、`skill-catalog`、`agent-instructions` |
| 随时间变 | 时间戳每次不同，注入时机也不定 | `time-context` |
| 随记忆增长 | 每轮累积重发，越聊越长 | `session-reference` |
| 按事件触发 | 只在对应事件发生时才出现 | `subagent-settled`、`schedule`、`compact-checkpoint` |

处理方式：`保留原样` / `替换为下文` / `追加下文` / `丢弃`。改完点保存，下一轮立即生效（不需要重启）。

> 卡片只显示「观测到过」的环节。要看全新会话的完整清单，**开一个新会话**再回来刷新。
> 观测结果跨插件重载保留；也可以用 `tools/dump-injections.mjs --seed` 从会话日志回填。

## 配置文件（可选，与设置页等价）

写在 profile 的 `cordis.patch.yml`：

```yaml
- id: ctx-interceptor
  config:
    debug: true                    # 每一步的观测/改写写入 ~/.dsh/ctx-interceptor-debug.log
    identity:
      enabled: false
      text: '你是……'
    rules:                         # 静态规则；设置页保存的覆盖优先级更高
      - kind: time-context
        action: drop
      - kind: runtime-context
        action: replace
        text: '【运行环境】Windows / 工作目录 D:\DshWork'
    extraContext:
      enabled: false
      kind: interceptor-context
      text: '……'
    summary:
      enabled: false
      mode: replace                # replace | append
      instruction: |
        把较早对话压缩成：任务目标、已确认决策、改动文件与关键事实、未完成事项。
```

`action` 取值：`keep` / `drop` / `replace` / `append`。

## 状态文件

| 文件 | 内容 |
|---|---|
| `~/.dsh/ctx-interceptor/observed.json` | 观测到的各环节内容（单条上限 40k 字符） |
| `~/.dsh/ctx-interceptor/overrides.json` | 设置页保存的改写 |
| `~/.dsh/ctx-interceptor-debug.log` | `debug: true` 时的逐事件记录 |

## 端点

| 方法 | 路径 | 作用 |
|---|---|---|
| GET | `/ctx-interceptor/state` | 观测到的环节 + 当前覆盖 |
| POST | `/ctx-interceptor/override` | 保存单个环节的改写（带同源校验） |

## 已知边界

1. **只改「决定」，不改已落盘日志**。历史消息改不了，只影响后续步骤。
2. `drop` 掉 `skill-catalog` 后，`tool-skill` 每步会重新尝试发布（按日志 digest 比对）。功能正确但有每步重复开销；要彻底去掉应禁用预设里的 `tool-skill` 行。
3. `llm/stream` 的改写依赖 `options` 未被调用方冻结；被冻结时跳过并记 warn。
4. 摘要改写只能改「摘要怎么写」，不能改「何时压缩 / 保留多少」——后者需自写 `CompactionEngine` 后端。

## 工具

`tools/dump-injections.mjs`：直接解压会话日志（多帧 zstd），列出所有 `user/message` 注入的 kind 与内容。

```powershell
$env:ELECTRON_RUN_AS_NODE=1
& "$env:DSH_NODE_EXECUTABLE" tools/dump-injections.mjs "<session.v4.jsonl.zstd 路径>"
```
