import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { computeGaugeHealth, gaugeHintText, occupancyOf, occupancyPercent, readAgentSignalMode, shouldInjectGauge, GAUGE_THRESHOLDS, type GaugeHealth, type GaugeThresholds } from '../shared/gauge'
import { gaugeThresholdsOf, readGaugeSettings, type GaugeConfigKey } from '../shared/gaugeConfig'
import type { ContextPressure, ContextTimeline } from '../shared/types'
import { makeHandoffDraftTool } from './handoffDraftTool'
import { makeHandoffTool } from './handoffTool'
import { makeMemoryTool } from './memoryTool'

const GAUGE_TOOL_NAME = 'context_gauge'

const MAX_OUTPUTS = 32

interface SessionLike {
  readonly seq?: unknown
  readonly header?: { origin?: unknown }
  snapshotEvents?(): unknown
}

interface SessionsFace {
  get(id: string): SessionLike | undefined
}

interface TokenMeterFace {
  contextPressure(session: SessionLike): { pressureTokens?: number; contextWindow?: number } | undefined
}

interface ProjectionsFace {
  snapshot(session: unknown, keys?: readonly string[]): { values?: Record<string, unknown> } | undefined
}

interface ToolsFace {
  register(tool: unknown): () => void
}

interface AgentLike {
  id?: unknown
  session?: SessionLike
}

interface ExecLike {
  agent?: AgentLike
}

interface PreStepInput {
  agent?: AgentLike
  step?: unknown
}

interface PreStepDecision {
  kind?: unknown
  messages?: unknown[]
}

type GaugeConfig = { agentSignal?: unknown } & { [Key in GaugeConfigKey]?: unknown }

interface ScanState {
  seq: number
  outputs: number[]
  input: number
  cacheRead: number
  cacheWrite: number
}

interface ScanEvent {
  type?: unknown
  data?: { usage?: Record<string, unknown>; message?: { content?: unknown }; interrupted?: unknown }
}

export interface GaugeReading {
  health: GaugeHealth
  cacheHitPct: number | null
}

const scans = new WeakMap<object, ScanState>()

function finiteOf(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' ? value as Record<string, unknown> : null
}

function hasTextBlock(block: unknown): boolean {
  if (block === null || typeof block !== 'object') return false
  const typed = block as { type?: unknown; text?: unknown }
  return typed.type === 'text' && typeof typed.text === 'string' && typed.text.trim() !== ''
}

function hasTextContent(content: unknown): boolean {
  return Array.isArray(content) && content.some(hasTextBlock)
}

function scanOf(session: SessionLike): ScanState {
  const key = session as object
  let events: unknown[] = []
  if (typeof session.snapshotEvents === 'function') {
    try {
      const raw = session.snapshotEvents()
      if (Array.isArray(raw)) events = raw
    } catch {}
  }
  const limit = events.length
  let state = scans.get(key)
  if (state === undefined || state.seq > limit) {
    state = { seq: 0, outputs: [], input: 0, cacheRead: 0, cacheWrite: 0 }
    scans.set(key, state)
  }
  for (let index = state.seq; index < limit; index += 1) {
    const raw = events[index]
    if (raw === null || raw === undefined || typeof raw !== 'object') continue
    const event = raw as ScanEvent
    if (event.type !== 'assistant/message') continue
    if (event.data?.interrupted === true) continue
    const usage = event.data?.usage
    if (usage === undefined) continue
    const hasText = hasTextContent(event.data?.message?.content)
    const output = finiteOf(usage.outputTokens)
    if (hasText && output !== null && output >= 0) {
      state.outputs.push(output)
      if (state.outputs.length > MAX_OUTPUTS) state.outputs.splice(0, state.outputs.length - MAX_OUTPUTS)
    }
    const input = finiteOf(usage.inputTokens)
    const cacheRead = finiteOf(usage.cacheReadTokens)
    const cacheWrite = finiteOf(usage.cacheWriteTokens)
    if (input !== null) state.input += input
    if (cacheRead !== null) state.cacheRead += cacheRead
    if (cacheWrite !== null) state.cacheWrite += cacheWrite
  }
  state.seq = limit
  return state
}

interface OccupancyReading {
  tokens: number | null
  pct: number | null
}

function occupancyReadingOf(session: SessionLike, tokenMeter: TokenMeterFace, projections?: ProjectionsFace): OccupancyReading {
  let pressure: ContextPressure | null = null
  let timeline: ContextTimeline | null = null
  if (projections !== undefined) {
    try {
      const values = asRecord(projections.snapshot(session, ['contextPressure', 'contextTimeline'])?.values)
      if (values !== null) {
        pressure = asRecord(values.contextPressure)
        timeline = asRecord(values.contextTimeline) as unknown as ContextTimeline | null
      }
    } catch {}
  }
  if (pressure === null) {
    try {
      pressure = asRecord(tokenMeter.contextPressure(session))
    } catch {}
  }
  if (timeline !== null) {
    const occupancy = occupancyOf(timeline, pressure)
    return { tokens: occupancy.tokens, pct: occupancy.pct }
  }
  if (pressure === null) return { tokens: null, pct: null }
  const tokens = pressure.projectedTokens ?? pressure.pressureTokens
  const window = pressure.contextWindow
  const pct = tokens !== undefined && window !== undefined && window > 0 ? occupancyPercent(tokens, window) : null
  return { tokens: tokens ?? null, pct }
}

export function gaugeReadingOf(
  session: SessionLike,
  tokenMeter: TokenMeterFace,
  projections?: ProjectionsFace,
  thresholds: GaugeThresholds = GAUGE_THRESHOLDS,
): GaugeReading {
  const scan = scanOf(session)
  const occupancy = occupancyReadingOf(session, tokenMeter, projections)
  const denominator = scan.input + scan.cacheRead + scan.cacheWrite
  const cacheHitPct = denominator > 0 ? scan.cacheRead / denominator * 100 : null
  const health = computeGaugeHealth({ tokens: occupancy.tokens, pressurePct: occupancy.pct, outputs: scan.outputs }, thresholds)
  return { health, cacheHitPct }
}

export function gaugeReadingText(reading: GaugeReading): string {
  const { health } = reading
  const pressure = health.pressurePct === null ? 'unknown' : `${health.pressurePct.toFixed(1)}%`
  const tokens = health.tokens === null ? 'unknown' : `${String(Math.round(health.tokens))} tokens`
  const cache = reading.cacheHitPct === null ? 'unknown' : `${reading.cacheHitPct.toFixed(0)}%`
  const recent = health.recent.length > 0 ? health.recent.map(value => Math.round(value)).join(', ') : '—'
  const trend = health.baseline === null
    ? `outputs: ${recent} tokens`
    : `outputs: ${recent} tokens vs baseline ${Math.round(health.baseline)}`
  const lines = [`context gauge: ${health.level}`, `pressure: ${tokens} (${pressure}) | session cache hit: ${cache}`, trend]
  if (shouldInjectGauge(health)) lines.push(gaugeHintText(health))
  return lines.join('\n')
}

function makeGaugeTool(
  sessions: SessionsFace,
  tokenMeter: TokenMeterFace,
  projections: ProjectionsFace | undefined,
  config: GaugeConfig,
): unknown {
  return {
    name: GAUGE_TOOL_NAME,
    description: 'Read-only context gauge for the current session: context pressure, session cache hit rate, and output-shrink health. Call when deciding whether to summarize progress or wrap up.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['ok', 'text'],
        properties: { ok: { type: 'boolean' }, text: { type: 'string' } },
      },
      render: (_args: unknown, value: { text?: unknown }) => [{ type: 'text', text: typeof value.text === 'string' ? value.text : '' }],
    },
    execute: (_args: unknown, exec: ExecLike) => {
      const id = exec.agent?.id
      if (typeof id !== 'string' || id === '') return { ok: false, text: 'No session context.' }
      const session = sessions.get(id)
      if (session === undefined) return { ok: false, text: 'Current session is unavailable.' }
      try {
        const thresholds = gaugeThresholdsOf(readGaugeSettings(config))
        return { ok: true, text: gaugeReadingText(gaugeReadingOf(session, tokenMeter, projections, thresholds)) }
      } catch (error) {
        return { ok: false, text: `Context gauge failed: ${error instanceof Error ? error.message : String(error)}` }
      }
    },
  }
}

export function applyAgentSignal(ctx: Context, config: GaugeConfig): void {
  const onCtx = ctx as unknown as { on(name: string, listener: unknown): () => void }
  const projections = (ctx as unknown as { sessionProjections?: ProjectionsFace }).sessionProjections
  ctx.inject(['tools', 'sessions', 'tokenMeter'] as never, (inner: Context) => {
    const tools = (inner as unknown as { tools?: ToolsFace }).tools
    const sessions = (inner as unknown as { sessions?: SessionsFace }).sessions
    const tokenMeter = (inner as unknown as { tokenMeter?: TokenMeterFace }).tokenMeter
    if (tools === undefined || sessions === undefined || tokenMeter === undefined) return
    let disposeGauge: (() => void) | null = null
    let disposeHandoff: (() => void) | null = null
    let disposeMemory: (() => void) | null = null
    let disposeDraft: (() => void) | null = null
    const disposeTools = (): void => {
      if (disposeGauge !== null) {
        const current = disposeGauge
        disposeGauge = null
        current()
      }
      if (disposeHandoff !== null) {
        const current = disposeHandoff
        disposeHandoff = null
        current()
      }
      if (disposeMemory !== null) {
        const current = disposeMemory
        disposeMemory = null
        current()
      }
      if (disposeDraft !== null) {
        const current = disposeDraft
        disposeDraft = null
        current()
      }
    }
    const sync = (): void => {
      const enabled = readAgentSignalMode(config.agentSignal) !== 'off'
      if (!enabled) {
        disposeTools()
        return
      }
      if (disposeGauge === null) {
        try {
          disposeGauge = tools.register(makeGaugeTool(sessions, tokenMeter, projections, config))
        } catch (error) {
          disposeGauge = null
          ;(ctx as unknown as { logger: { warn(message: string): void } }).logger.warn(`dsh-context: gauge tool registration failed: ${String(error)}`)
        }
      }
      if (disposeHandoff === null) {
        try {
          disposeHandoff = tools.register(makeHandoffTool(sessions))
        } catch (error) {
          disposeHandoff = null
          ;(ctx as unknown as { logger: { warn(message: string): void } }).logger.warn(`dsh-context: handoff tool registration failed: ${String(error)}`)
        }
      }
      if (disposeMemory === null) {
        try {
          disposeMemory = tools.register(makeMemoryTool(sessions))
        } catch (error) {
          disposeMemory = null
          ;(ctx as unknown as { logger: { warn(message: string): void } }).logger.warn(`dsh-context: memory tool registration failed: ${String(error)}`)
        }
      }
      if (disposeDraft === null) {
        try {
          disposeDraft = tools.register(makeHandoffDraftTool(sessions))
        } catch (error) {
          disposeDraft = null
          ;(ctx as unknown as { logger: { warn(message: string): void } }).logger.warn(`dsh-context: handoff draft tool registration failed: ${String(error)}`)
        }
      }
    }
    sync()
    inner.effect(() => onCtx.on('loader/volatile-update', sync), 'dsh-context: gauge mode')
    inner.effect(() => disposeTools, 'dsh-context: gauge tools')
  })
  ctx.inject(['sessions', 'tokenMeter'] as never, (inner: Context) => {
    const sessions = (inner as unknown as { sessions?: SessionsFace }).sessions
    const tokenMeter = (inner as unknown as { tokenMeter?: TokenMeterFace }).tokenMeter
    if (sessions === undefined || tokenMeter === undefined) return
    const lastInjected = new WeakMap<object, number>()
    const listener = async (input: PreStepInput, next: () => Promise<PreStepDecision>): Promise<PreStepDecision> => {
      const decision = await next()
      try {
        if (decision.kind !== 'enter') return decision
        if (readAgentSignalMode(config.agentSignal) !== 'event-opt-in') return decision
        const step = finiteOf(input.step)
        if (step === null || step <= 1) return decision
        const agent = input.agent
        const session = agent?.session ?? (typeof agent?.id === 'string' ? sessions.get(agent.id) : undefined)
        if (session === undefined || session.header?.origin === 'subagent') return decision
        const settings = readGaugeSettings(config)
        const thresholds = gaugeThresholdsOf(settings)
        const reading = gaugeReadingOf(session, tokenMeter, projections, thresholds)
        if (!shouldInjectGauge(reading.health)) return decision
        const seq = finiteOf(Number(session.seq)) ?? 0
        const previous = lastInjected.get(session)
        if (previous !== undefined && seq - previous < settings.eventCooldownSeqs) return decision
        lastInjected.set(session, seq)
        const messages = Array.isArray(decision.messages) ? decision.messages : []
        return {
          ...decision,
          messages: [...messages, {
            id: randomUUID(),
            role: 'user',
            content: [{ type: 'text', text: gaugeHintText(reading.health) }],
            source: { kind: 'context-gauge', form: 'notice', summary: 'context gauge hint' },
          }],
        }
      } catch {}
      return decision
    }
    inner.effect(() => onCtx.on('agent/pre-step', listener), 'dsh-context: gauge pre-step')
  })
}
