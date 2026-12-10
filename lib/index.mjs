/**
 * dsh-ctx-interceptor — 接管 DSH 原生注入点的改写层。
 *
 * 设计前提：**不关任何原生插件**。原生上下文注入、记忆注入、摘要注入照常发生，
 * 本插件插在它们和模型之间，接收它们的产物、按规则改写、再放行。
 *
 * 三个接收点（全部是官方 waterfall，不是 hack）：
 *   1. `agent/pre-step`  —— 消息级。原生各插件把注入塞进 decision.messages，
 *      我们拿到的就是完整列表，可按 source.kind 逐条改写。改写后的 messages
 *      才是最终落盘并进入该步请求的那份，因此改写合法且可回放。
 *   2. `llm/stream`      —— 请求级。摘要请求带 `purpose: 'compaction'`，
 *      我们在这里换掉摘要指令。
 *   3. `ctx.systemPrompt.section()` —— 身份段（可选，叠加在原生 persona 之上）。
 *
 * 设置页（浏览器半边 lib/client.js）通过自有端点读写：
 *   GET  /ctx-interceptor/state    —— 观测到的注入环节 + 当前覆盖
 *   POST /ctx-interceptor/override —— 保存某个 kind 的改写
 */

import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

/** Cordis 插件名。 */
export const name = 'ctx-interceptor'

/** 允许的改写动作。 */
const ACTIONS = new Set(['keep', 'drop', 'replace', 'append'])

/** 观测与覆盖的落盘位置。 */
const STATE_DIR = join(homedir(), '.dsh', 'ctx-interceptor')
const OBSERVED_FILE = join(STATE_DIR, 'observed.json')
const OVERRIDES_FILE = join(STATE_DIR, 'overrides.json')

/** 单个 kind 保留的原文上限，避免 skill-catalog 这类大块把状态文件撑爆。 */
const OBSERVED_TEXT_CAP = 40_000

/**
 * 每个注入环节的确定性等级：同一插件环境下，它的内容会不会随会话变化。
 * 依据是各插件自身的行为（技能按会话 cwd 发现、记忆每轮累积等），不是猜测。
 */
const DETERMINISM = {
  'runtime-context': { level: 'workspace', note: '含工作目录、文件策略、权限预设' },
  'skill-catalog': { level: 'workspace', note: '技能按会话工作目录发现' },
  'agent-instructions': { level: 'workspace', note: '读取工作区的 AGENTS.md / CLAUDE.md' },
  'time-context': { level: 'time', note: '时间戳每次都不同，且按 10 分钟间隔择机注入' },
  'session-reference': { level: 'memory', note: '每轮累积重发，随记忆库增长' },
  'subagent-settled': { level: 'event', note: '子 agent 结束时才出现' },
  'subagent-report': { level: 'event', note: '子 agent 汇报时出现' },
  'schedule': { level: 'event', note: '定时任务到期才出现' },
  'compact-checkpoint': { level: 'event', note: '上下文压缩发生时出现' },
  'model-selection': { level: 'event', note: '切换模型时出现' },
  'skill-invocation': { level: 'event', note: '显式调用 skill 时出现' },
  'goal': { level: 'event', note: '目标状态变化时出现' },
  'team-message': { level: 'event', note: '团队消息到达时出现' },
  'working-directory': { level: 'event', note: '切换工作目录时出现' },
}

/** 等级 → 展示文案。 */
const LEVELS = {
  fixed: { label: '固定', hint: '同一插件环境下，每次会话内容一致' },
  workspace: { label: '随工作区变', hint: '换工作目录或权限预设就会变' },
  time: { label: '随时间变', hint: '时间戳每次不同，注入时机也不定' },
  memory: { label: '随记忆增长', hint: '每轮累积重发，越聊越长' },
  event: { label: '按事件触发', hint: '只在对应事件发生时才出现' },
  unknown: { label: '未分类', hint: '本插件还没有这个环节的分类，按实测判断' },
}

/**
 * 取一个注入环节的确定性描述。
 * @param kind - 注入来源 kind。
 * @returns 等级、展示文案与判定依据。
 */
function determinismOf(kind) {
  const known = DETERMINISM[kind]
  const level = known?.level ?? 'unknown'
  const meta = LEVELS[level] ?? LEVELS.unknown
  return { level, label: meta.label, hint: meta.hint, note: known?.note ?? '' }
}

/**
 * 归一化用户配置。
 * @param raw - profile patch 传入的原始 config。
 * @returns 归一化后的配置。
 */
function normalize(raw) {
  const c = raw !== null && typeof raw === 'object' ? raw : {}
  const identity = c.identity !== null && typeof c.identity === 'object' ? c.identity : {}
  const extra = c.extraContext !== null && typeof c.extraContext === 'object' ? c.extraContext : {}
  const summary = c.summary !== null && typeof c.summary === 'object' ? c.summary : {}

  const rules = []
  if (Array.isArray(c.rules)) {
    for (const rule of c.rules) {
      if (rule === null || typeof rule !== 'object') continue
      if (typeof rule.kind !== 'string' || rule.kind === '') continue
      if (!ACTIONS.has(rule.action)) continue
      rules.push({ kind: rule.kind, action: rule.action, text: typeof rule.text === 'string' ? rule.text : '' })
    }
  }

  return {
    debug: c.debug === true,
    debugFile: typeof c.debugFile === 'string' && c.debugFile !== ''
      ? c.debugFile
      : join(homedir(), '.dsh', 'ctx-interceptor-debug.log'),
    identity: { enabled: identity.enabled === true, text: typeof identity.text === 'string' ? identity.text : '' },
    rules,
    extraContext: {
      enabled: extra.enabled === true,
      kind: typeof extra.kind === 'string' && extra.kind !== '' ? extra.kind : 'interceptor-context',
      text: typeof extra.text === 'string' ? extra.text : '',
    },
    summary: {
      enabled: summary.enabled === true,
      mode: summary.mode === 'append' ? 'append' : 'replace',
      instruction: typeof summary.instruction === 'string' ? summary.instruction : '',
    },
  }
}

/** 读取 JSON 文件，失败返回兜底值。 */
function readJson(file, fallback) {
  try {
    if (!existsSync(file)) return fallback
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    return parsed !== null && typeof parsed === 'object' ? parsed : fallback
  } catch {
    return fallback
  }
}

/** 原子写 JSON（先写临时文件再改名）。 */
function writeJson(file, value) {
  try {
    mkdirSync(dirname(file), { recursive: true })
    const tmp = `${file}.tmp`
    writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8')
    renameSync(tmp, file)
  } catch {
    // 落盘失败不影响主流程
  }
}

/** 从消息里取纯文本。 */
function textOf(message) {
  const content = Array.isArray(message?.content) ? message.content : []
  return content
    .map((block) => (block !== null && typeof block === 'object' && block.type === 'text' ? block.text : ''))
    .join('')
}

/**
 * 按动作改写一条注入消息。不原地修改：原生消息可能被冻结且被其它消费者共享。
 * @param message - 原始注入消息。
 * @param action - keep / drop / replace / append。
 * @param text - 替换或追加的文本。
 * @returns 改写后的消息，或 null 表示丢弃。
 */
function rewrite(message, action, text) {
  if (action === 'drop') return null
  if (action === 'replace') return { ...message, content: [{ type: 'text', text }] }
  if (action === 'append') {
    const content = Array.isArray(message.content) ? message.content : []
    return { ...message, content: [...content, { type: 'text', text }] }
  }
  return message
}

/** 限制请求体大小并读成字符串。 */
function readBody(req, limit = 2_000_000) {
  return new Promise((resolve) => {
    let size = 0
    const chunks = []
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > limit) {
        resolve(null)
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', () => resolve(null))
  })
}

/** 同源校验：有 Origin 且 host 不一致则拒绝。 */
function isCrossOrigin(headers, host) {
  const origin = headers?.origin
  if (typeof origin !== 'string' || origin === '') return false
  try {
    return new URL(origin).host !== host
  } catch {
    return true
  }
}

/**
 * 挂载拦截层。
 * @param ctx - 插件上下文（Host 根作用域）。
 * @param rawConfig - profile patch 里的 config。
 */
export function apply(ctx, rawConfig) {
  const cfg = normalize(rawConfig)
  const logger = ctx.logger
  const warn = (message) => logger?.warn?.(`[ctx-interceptor] ${message}`)

  const debug = (record) => {
    if (!cfg.debug) return
    try {
      mkdirSync(dirname(cfg.debugFile), { recursive: true })
      appendFileSync(cfg.debugFile, `${JSON.stringify({ at: new Date().toISOString(), ...record })}\n`, 'utf8')
    } catch {
      // 调试写入失败绝不影响主流程。
    }
  }

  // ── 观测与覆盖状态 ────────────────────────────────────────────────────
  /** kind → { kind, chars, text, at, seen } */
  const observed = new Map()
  /** kind → { mode, text } */
  let overrides = readJson(OVERRIDES_FILE, {})
  let observedTimer = null

  // 观测结果跨重载保留：插件重载后卡片不会变空。
  {
    const stored = readJson(OBSERVED_FILE, {})
    for (const [kind, record] of Object.entries(stored)) {
      if (record !== null && typeof record === 'object' && typeof record.kind === 'string') {
        observed.set(kind, record)
      }
    }
  }

  const flushObserved = () => {
    observedTimer = null
    const out = {}
    for (const [kind, record] of observed) out[kind] = record
    writeJson(OBSERVED_FILE, out)
  }

  const recordObservation = (kind, text) => {
    const previous = observed.get(kind)
    const chars = text.length
    // 内容没变就只更新计数，避免每步都重写状态文件。
    if (previous !== undefined && previous.chars === chars && previous.text === text) {
      previous.seen += 1
      previous.at = new Date().toISOString()
    } else {
      observed.set(kind, {
        kind,
        chars,
        text: text.length > OBSERVED_TEXT_CAP ? text.slice(0, OBSERVED_TEXT_CAP) : text,
        truncated: text.length > OBSERVED_TEXT_CAP,
        at: new Date().toISOString(),
        seen: (previous?.seen ?? 0) + 1,
      })
    }
    if (observedTimer === null) observedTimer = setTimeout(flushObserved, 1500)
  }

  const stateBody = () => JSON.stringify({
    kinds: [...observed.values()]
      .sort((a, b) => b.chars - a.chars)
      .map((item) => {
        const override = overrides[item.kind]
        const mode = override === undefined ? 'keep' : override.mode
        const overrideChars = override === undefined || typeof override.text !== 'string' ? 0 : override.text.length
        const effectiveChars = mode === 'drop'
          ? 0
          : mode === 'replace' ? overrideChars : mode === 'append' ? item.chars + overrideChars : item.chars
        return {
          kind: item.kind,
          chars: item.chars,
          seen: item.seen,
          at: item.at,
          truncated: item.truncated === true,
          observed: item.text,
          override: override ?? null,
          determinism: determinismOf(item.kind),
          effective: { mode, chars: effectiveChars },
        }
      }),
    overrides,
    debug: cfg.debug,
    stateDir: STATE_DIR,
  })

  debug({ event: 'mount', identity: cfg.identity.enabled, summary: cfg.summary.enabled })

  // ── 1) 身份段：叠加在原生 persona 之上（不替换）────────────────────────
  const systemPrompt = typeof ctx.get === 'function' ? ctx.get('systemPrompt') : undefined
  if (cfg.identity.enabled && cfg.identity.text.trim() !== '') {
    if (systemPrompt !== undefined && typeof systemPrompt.section === 'function') {
      ctx.effect(
        () => systemPrompt.section({
          name: 'plugin:ctx-interceptor-identity',
          order: 0,
          text: cfg.identity.text,
        }),
        'ctx-interceptor.identity',
      )
      debug({ event: 'identity-registered' })
    } else {
      warn('identity enabled but systemPrompt service unavailable')
    }
  }

  // ── 2) 消息级拦截：接收原生上下文/记忆注入，观测并改写 ─────────────────
  ctx.on('agent/pre-step', async ({ messages, step, signal }, next) => {
    const decision = await next()
    if (decision === null || typeof decision !== 'object') return decision
    if (decision.kind === 'reject' || signal?.aborted) return decision

    try {
      const incoming = Array.isArray(decision.messages)
        ? decision.messages
        : Array.isArray(messages) ? messages : []

      const outgoing = []
      for (const message of incoming) {
        const kind = message?.source?.kind ?? 'user'
        const text = textOf(message)
        if (kind !== 'user') recordObservation(kind, text)

        // 设置页保存的覆盖优先，其次是 profile 里的静态规则。
        const override = overrides[kind]
        const rule = cfg.rules.find((candidate) => candidate.kind === kind)
        const action = override !== undefined && ACTIONS.has(override.mode)
          ? override.mode
          : rule?.action
        const ruleText = override !== undefined && typeof override.text === 'string'
          ? override.text
          : (rule?.text ?? '')

        if (action === undefined || action === 'keep') {
          outgoing.push(message)
          continue
        }
        const rewritten = rewrite(message, action, ruleText)
        if (rewritten !== null) outgoing.push(rewritten)
        debug({ event: 'rewrite', step, kind, action })
      }

      if (cfg.extraContext.enabled && cfg.extraContext.text.trim() !== '') {
        outgoing.push({
          id: randomUUID(),
          role: 'user',
          content: [{ type: 'text', text: cfg.extraContext.text }],
          source: { kind: cfg.extraContext.kind, plugin: name, form: 'notice', summary: '拦截器注入' },
        })
        debug({ event: 'extra-context', step })
      }

      return { ...decision, messages: outgoing }
    } catch (error) {
      warn(`pre-step rewrite failed: ${error instanceof Error ? error.message : String(error)}`)
      return decision
    }
  }, { prepend: true })

  // ── 3) 摘要请求拦截：认 purpose === 'compaction' 换掉摘要指令 ──────────
  ctx.on('llm/stream', (options, next) => {
    try {
      if (!cfg.summary.enabled || cfg.summary.instruction.trim() === '') return next()
      if (options?.purpose !== 'compaction') return next()
      if (!Array.isArray(options.messages) || options.messages.length === 0) return next()
      if (Object.isFrozen(options)) {
        warn('summary rewrite skipped: options is frozen by caller')
        return next()
      }

      const messages = [...options.messages]
      const last = messages[messages.length - 1]
      const content = Array.isArray(last?.content) ? last.content : []
      messages[messages.length - 1] = cfg.summary.mode === 'append'
        ? { ...last, content: [...content, { type: 'text', text: cfg.summary.instruction }] }
        : { ...last, content: [{ type: 'text', text: cfg.summary.instruction }] }
      options.messages = messages
      debug({ event: 'summary-rewrite', mode: cfg.summary.mode })
    } catch (error) {
      warn(`llm/stream rewrite failed: ${error instanceof Error ? error.message : String(error)}`)
    }
    return next()
  })

  // ── 4) 设置页端点（自有前缀，避开 /api/*）──────────────────────────────
  const webServer = typeof ctx.get === 'function' ? ctx.get('webServer') : undefined
  if (webServer !== undefined && typeof webServer.register === 'function') {
    const json = (res, status, body, extra = {}) => {
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extra })
      res.end(body)
    }

    ctx.effect(() => [
      webServer.register({
        kind: 'exact',
        path: '/ctx-interceptor/state',
        handler: async (req, res) => {
          try {
            if (req.method !== 'GET') {
              json(res, 405, JSON.stringify({ error: 'use GET' }), { allow: 'GET' })
              return
            }
            json(res, 200, stateBody())
          } catch (error) {
            json(res, 500, JSON.stringify({ error: error instanceof Error ? error.message : String(error) }))
          }
        },
      }),
      webServer.register({
        kind: 'exact',
        path: '/ctx-interceptor/override',
        handler: async (req, res) => {
          try {
            if (req.method !== 'POST') {
              json(res, 405, JSON.stringify({ error: 'use POST' }), { allow: 'POST' })
              return
            }
            if (isCrossOrigin(req.headers, req.headers.host)) {
              json(res, 403, JSON.stringify({ error: 'cross-origin request rejected' }))
              return
            }
            const raw = await readBody(req)
            if (raw === null) {
              json(res, 413, JSON.stringify({ error: 'request body too large' }))
              return
            }
            let body
            try {
              body = JSON.parse(raw === '' ? '{}' : raw)
            } catch {
              json(res, 400, JSON.stringify({ error: 'invalid JSON body' }))
              return
            }
            const kind = typeof body?.kind === 'string' ? body.kind : ''
            const mode = typeof body?.mode === 'string' ? body.mode : ''
            if (kind === '' || !ACTIONS.has(mode)) {
              json(res, 400, JSON.stringify({ error: 'kind and a valid mode are required' }))
              return
            }
            const text = typeof body?.text === 'string' ? body.text : ''
            const next = { ...overrides }
            if (mode === 'keep') delete next[kind]
            else next[kind] = { mode, text }
            overrides = next
            writeJson(OVERRIDES_FILE, overrides)
            debug({ event: 'override-saved', kind, mode })
            json(res, 200, stateBody())
          } catch (error) {
            json(res, 500, JSON.stringify({ error: error instanceof Error ? error.message : String(error) }))
          }
        },
      }),
    ], 'ctx-interceptor: settings routes')
    debug({ event: 'routes-registered' })
  } else {
    warn('webServer service unavailable; settings routes disabled')
  }

  debug({ event: 'ready' })
}
