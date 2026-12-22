import { join } from 'node:path'
import { stringOf } from '../shared/decode'
import { HANDOFF_FILE_NAME, handoffMetaOf, parseHandoff } from '../shared/handoff'
import { readHandoffFile } from './handoff'
import { asRecord } from './record'

export const HANDOFF_TOOL_NAME = 'context_handoff'

const MAX_TRACKED_SESSIONS = 64

const MAX_FIELD_CHARS = 240

const MAX_ISSUE_CHARS = 160

const CHANGE_NOTE = 'note: HANDOFF.md changed since this session first read it; start a new session to reload the changed handoff.'

interface SessionsFace {
  get(id: string): unknown
}

interface AgentLike {
  id?: unknown
}

interface ExecLike {
  agent?: AgentLike
}

interface SessionLike {
  header?: unknown
}

function clipText(value: string, max: number): string {
  const flat = value.replace(/\s+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat
}

function rememberBaseline(map: Map<string, string>, sessionId: string, hash: string): void {
  map.delete(sessionId)
  map.set(sessionId, hash)
  if (map.size > MAX_TRACKED_SESSIONS) map.delete(map.keys().next().value as string)
}

export function makeHandoffTool(sessions: SessionsFace): unknown {
  const baselines = new Map<string, string>()
  return {
    name: HANDOFF_TOOL_NAME,
    description: 'Read-only handoff status for the current session: reports whether the workspace HANDOFF.md exists, its handoff_id, content status, staleness within this session, and the Goal, State, and Next action summary. Call when resuming or before deciding whether a handoff is needed.',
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
    execute: async (_args: unknown, exec: ExecLike): Promise<{ ok: boolean; text: string }> => {
      const id = stringOf(exec.agent?.id)
      if (id === undefined) return { ok: false, text: 'No session context.' }
      try {
        const session = asRecord(sessions.get(id))
        const workspace = stringOf(asRecord((session as SessionLike | null)?.header)?.cwd)
        if (session === null || workspace === undefined) return { ok: false, text: 'No session workspace.' }
        const path = join(workspace, HANDOFF_FILE_NAME)
        const file = await readHandoffFile(workspace)
        const previous = baselines.get(id)
        if (file === null) return { ok: true, text: `context handoff: missing | stale: ${String(previous !== undefined)}\npath: ${path}` }
        const stale = previous !== undefined && previous !== file.hash
        if (previous === undefined) rememberBaseline(baselines, id, file.hash)
        const parsed = parseHandoff(file.text)
        if (!parsed.ok) {
          const meta = handoffMetaOf(file.text)
          const issues = parsed.issues.slice(0, 3).map(issue => clipText(issue.message, MAX_ISSUE_CHARS)).join('; ')
          const lines = [
            `context handoff: invalid | stale: ${String(stale)}`,
            `path: ${path}`,
            `handoff_id: ${meta.handoffId ?? 'unknown'}`,
            `issues: ${issues}`,
          ]
          if (stale) lines.push(CHANGE_NOTE)
          return {
            ok: true,
            text: lines.join('\n'),
          }
        }
        const doc = parsed.doc
        const lines = [
          `context handoff: ${doc.frontMatter.status} | handoff_id: ${doc.frontMatter.handoff_id} | stale: ${String(stale)} | hash: ${file.hash}`,
          `path: ${path}`,
          `title: ${clipText(doc.title, MAX_FIELD_CHARS)}`,
          `goal: ${clipText(doc.goal, MAX_FIELD_CHARS)}`,
          `state: ${clipText(doc.state, MAX_FIELD_CHARS)}`,
          `next action: ${clipText(doc.nextAction, MAX_FIELD_CHARS)}`,
        ]
        if (stale) lines.push(CHANGE_NOTE)
        return { ok: true, text: lines.join('\n') }
      } catch (error) {
        return { ok: false, text: `Context handoff failed: ${error instanceof Error ? error.message : String(error)}` }
      }
    },
  }
}
