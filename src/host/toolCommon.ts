import { stringOf } from '../shared/decode'
import { asRecord } from './record'

export const TOOL_SESSION_WINDOW = 64

export const MAX_ISSUE_CHARS = 160

export interface SessionsFace {
  get(id: string): unknown
}

export interface AgentLike {
  id?: unknown
}

export interface ExecLike {
  agent?: AgentLike
}

export interface ToolTextResult {
  ok: boolean
  text: string
}

interface SessionLike {
  header?: unknown
}

export function clipText(value: string, max: number): string {
  const flat = value.replace(/\s+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat
}

export function rememberBaseline(map: Map<string, string>, sessionId: string, hash: string): void {
  map.delete(sessionId)
  map.set(sessionId, hash)
  if (map.size > TOOL_SESSION_WINDOW) map.delete(map.keys().next().value as string)
}

export function sessionWorkspaceOf(sessions: SessionsFace, sessionId: string): string | undefined {
  const session = asRecord(sessions.get(sessionId)) as SessionLike | null
  return stringOf(asRecord(session?.header)?.cwd)
}

export function toolOutputOf(): {
  schema: Record<string, unknown>
  render: (args: unknown, value: { text?: unknown }) => unknown
} {
  return {
    schema: {
      type: 'object',
      additionalProperties: false,
      required: ['ok', 'text'],
      properties: { ok: { type: 'boolean' }, text: { type: 'string' } },
    },
    render: (_args: unknown, value: { text?: unknown }) => [{ type: 'text', text: typeof value.text === 'string' ? value.text : '' }],
  }
}
