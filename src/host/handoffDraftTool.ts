import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { stringOf } from '../shared/decode'
import {
  HANDOFF_DRAFT_FILE_NAME,
  HANDOFF_FILE_NAME,
  handoffBytes,
  handoffCoreLineCount,
  handoffHash,
  parseHandoff,
} from '../shared/handoff'
import { writeHandoffDraftFile } from './handoff'
import {
  MAX_ISSUE_CHARS,
  clipText,
  sessionWorkspaceOf,
  toolOutputOf,
  type ExecLike,
  type SessionsFace,
  type ToolTextResult,
} from './toolCommon'

export const HANDOFF_DRAFT_TOOL_NAME = 'context_handoff_draft'

const TOOL_DESCRIPTION = 'Write or replace the HANDOFF draft (HANDOFF.draft.md) for the next session: pass the complete markdown (front matter plus all HANDOFF sections). The draft is validated against the HANDOFF format and never changes HANDOFF.md; the user reviews and confirms it into HANDOFF.md from the plugin UI. Call when the gauge reports watch or handoff pressure and the current handoff is missing, invalid, or out of date.'

export function makeHandoffDraftTool(sessions: SessionsFace): unknown {
  return {
    name: HANDOFF_DRAFT_TOOL_NAME,
    description: TOOL_DESCRIPTION,
    parameters: {
      type: 'object',
      properties: {
        markdown: {
          type: 'string',
          description: 'Complete HANDOFF markdown: front matter, title, Goal, State, Done, Verified, Decisions, Blockers & Assumptions, Next action (single), Do not, and Pointers.',
        },
      },
      required: ['markdown'],
      additionalProperties: false,
    },
    output: toolOutputOf(),
    execute: async (args: unknown, exec: ExecLike): Promise<ToolTextResult> => {
      const id = stringOf(exec.agent?.id)
      if (id === undefined) return { ok: false, text: 'No session context.' }
      try {
        const workspace = sessionWorkspaceOf(sessions, id)
        if (workspace === undefined) return { ok: false, text: 'No session workspace.' }
        const record = args !== null && typeof args === 'object' ? args as Record<string, unknown> : {}
        const markdown = stringOf(record.markdown)
        if (markdown === undefined || markdown.trim() === '') return { ok: false, text: 'markdown is required.' }
        const parsed = parseHandoff(markdown)
        if (!parsed.ok) {
          const issues = parsed.issues.slice(0, 3).map(issue => clipText(issue.message, MAX_ISSUE_CHARS)).join('; ')
          return { ok: true, text: ['context handoff draft: not saved', `issues: ${issues}`].join('\n') }
        }
        await writeHandoffDraftFile(workspace, markdown, randomUUID())
        return {
          ok: true,
          text: [
            'context handoff draft: saved',
            `path: ${join(workspace, HANDOFF_DRAFT_FILE_NAME)}`,
            `hash: ${handoffHash(markdown)}`,
            `lines: ${String(handoffCoreLineCount(markdown))} | bytes: ${String(handoffBytes(markdown))}`,
            `note: draft only; HANDOFF.md (${join(workspace, HANDOFF_FILE_NAME)}) is unchanged until the user confirms this draft in the plugin UI.`,
          ].join('\n'),
        }
      } catch (error) {
        return { ok: false, text: `Context handoff draft failed: ${error instanceof Error ? error.message : String(error)}` }
      }
    },
  }
}
