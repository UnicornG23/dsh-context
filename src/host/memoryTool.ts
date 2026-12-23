import { join } from 'node:path'
import { stringOf } from '../shared/decode'
import { MEMORY_FILE_NAME, MEMORY_MAX_LINES, validateMemory } from '../shared/memoryIndex'
import {
  MAX_ISSUE_CHARS,
  clipText,
  rememberBaseline,
  sessionWorkspaceOf,
  toolOutputOf,
  type ExecLike,
  type SessionsFace,
  type ToolTextResult,
} from './toolCommon'
import { readWorkspaceFile } from './workspaceFile'

export const MEMORY_TOOL_NAME = 'context_memory'

const MAX_OUTPUT_CHARS = 8_000

const CHANGE_NOTE = 'note: MEMORY.md changed since this session first read it; start a new session to reload the changed memory.'

export function makeMemoryTool(sessions: SessionsFace): unknown {
  const baselines = new Map<string, string>()
  return {
    name: MEMORY_TOOL_NAME,
    description: 'Read-only long-term memory for the current session: reports the workspace MEMORY.md index, its hash, staleness within this session, referenced topic files, and the memory text. Once a session reads it, later edits are reported as stale instead of reloaded.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    output: toolOutputOf(),
    execute: async (_args: unknown, exec: ExecLike): Promise<ToolTextResult> => {
      const id = stringOf(exec.agent?.id)
      if (id === undefined) return { ok: false, text: 'No session context.' }
      try {
        const workspace = sessionWorkspaceOf(sessions, id)
        if (workspace === undefined) return { ok: false, text: 'No session workspace.' }
        const path = join(workspace, MEMORY_FILE_NAME)
        const file = await readWorkspaceFile(workspace, MEMORY_FILE_NAME)
        const previous = baselines.get(id)
        if (file === null) {
          const lines = [`context memory: missing | stale: ${String(previous !== undefined)}`, `path: ${path}`]
          if (previous !== undefined) lines.push(CHANGE_NOTE)
          return { ok: true, text: lines.join('\n') }
        }
        if (previous !== undefined && previous !== file.hash) {
          return {
            ok: true,
            text: [
              `context memory: stale | stale: true | hash: ${file.hash}`,
              `path: ${path}`,
              CHANGE_NOTE,
            ].join('\n'),
          }
        }
        const validation = validateMemory(file.text)
        if (!validation.ok) {
          const issues = validation.issues.slice(0, 3).map(issue => clipText(issue.message, MAX_ISSUE_CHARS)).join('; ')
          return {
            ok: true,
            text: [
              `context memory: invalid | stale: false | hash: ${file.hash}`,
              `path: ${path}`,
              `lines: ${String(validation.meta.lines)}/${String(MEMORY_MAX_LINES)} | bytes: ${String(validation.meta.bytes)}`,
              `issues: ${issues}`,
            ].join('\n'),
          }
        }
        if (previous === undefined) rememberBaseline(baselines, id, file.hash)
        const topics = validation.meta.topics.length > 0 ? validation.meta.topics.join(', ') : 'none'
        const lines = [
          `context memory: ok | stale: false | hash: ${file.hash}`,
          `path: ${path}`,
          `lines: ${String(validation.meta.lines)}/${String(MEMORY_MAX_LINES)} | bytes: ${String(validation.meta.bytes)}`,
          `topics: ${topics}`,
          '---',
        ]
        lines.push(file.text.length > MAX_OUTPUT_CHARS
          ? `${file.text.slice(0, MAX_OUTPUT_CHARS)}\n[memory clipped; read ${path} for the rest]`
          : file.text)
        return { ok: true, text: lines.join('\n') }
      } catch (error) {
        return { ok: false, text: `Context memory failed: ${error instanceof Error ? error.message : String(error)}` }
      }
    },
  }
}
