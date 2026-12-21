import { HANDOFF_ROUTE } from './apiRoutes'
import { asRecord } from './wire'
import type {
  HandoffConfirmValue,
  HandoffDraftValue,
  HandoffFrontMatter,
  HandoffIssue,
  HandoffStatusName,
  HandoffStatusValue,
} from '../shared/handoff'
import type {
  HandoffSuggestionLevel,
  HandoffSuggestionReason,
  HandoffSuggestionValue,
} from '../shared/handoffSuggestion'

export class HandoffApiError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly issues: readonly HandoffIssue[] = [],
    readonly currentHash: string | null = null,
  ) {
    super(message)
    this.name = 'HandoffApiError'
  }
}

function textOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function issuesOf(value: unknown): HandoffIssue[] {
  if (!Array.isArray(value)) return []
  const issues: HandoffIssue[] = []
  for (const entry of value) {
    const record = asRecord(entry)
    if (record === null || typeof record.code !== 'string' || typeof record.message !== 'string') continue
    issues.push({ code: record.code, message: record.message })
  }
  return issues
}

function malformedOf(label: string): HandoffApiError {
  return new HandoffApiError('dsh-context/handoff-response', `The handoff route returned malformed ${label} data.`)
}

async function postHandoff(body: unknown): Promise<Record<string, unknown>> {
  let response: Response
  try {
    response = await fetch(HANDOFF_ROUTE, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  } catch (err) {
    throw new HandoffApiError('network', textOf(err))
  }
  let parsed: unknown
  try {
    parsed = await response.json()
  } catch {
    throw new HandoffApiError('dsh-context/handoff-response', `The handoff route returned HTTP ${response.status}.`)
  }
  const envelope = asRecord(parsed)
  if (envelope === null) throw new HandoffApiError('dsh-context/handoff-response', 'The handoff route returned an unreadable response.')
  if (envelope.ok !== true) {
    const error = asRecord(envelope.error)
    const code = typeof error?.code === 'string' ? error.code : 'dsh-context/handoff-error'
    const message = typeof error?.message === 'string' ? error.message : 'The handoff request failed.'
    const currentHash = error?.currentHash
    throw new HandoffApiError(code, message, issuesOf(error?.issues), typeof currentHash === 'string' ? currentHash : null)
  }
  return envelope
}

function nullableStringOf(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

function nullableNumberOf(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function statusNameOf(value: unknown): HandoffStatusName | null {
  return value === 'draft' || value === 'confirmed' || value === 'stale' || value === 'archived' ? value : null
}

function frontMatterOf(value: unknown): HandoffFrontMatter | null {
  const record = asRecord(value)
  if (record === null
    || typeof record.handoff_version !== 'number'
    || typeof record.handoff_id !== 'string'
    || typeof record.source_session !== 'string'
    || typeof record.source_seq !== 'number'
    || typeof record.created_at !== 'string'
    || typeof record.status !== 'string') return null
  return record as unknown as HandoffFrontMatter
}

export function decodeHandoffStatus(value: unknown): HandoffStatusValue | null {
  const record = asRecord(value)
  if (record === null || typeof record.path !== 'string' || typeof record.exists !== 'boolean') return null
  return {
    path: record.path,
    exists: record.exists,
    hash: nullableStringOf(record.hash),
    mtime: nullableNumberOf(record.mtime),
    stale: record.stale === true,
    expectedHash: nullableStringOf(record.expectedHash),
    handoffId: nullableStringOf(record.handoffId),
    handoffStatus: statusNameOf(record.handoffStatus),
    verifiedAt: nullableStringOf(record.verifiedAt),
  }
}

export function decodeHandoffDraft(value: unknown): HandoffDraftValue | null {
  const record = asRecord(value)
  if (record === null || typeof record.text !== 'string' || typeof record.path !== 'string' || typeof record.hash !== 'string') return null
  const frontMatter = frontMatterOf(record.frontMatter)
  const status = decodeHandoffStatus(record.status)
  const session = asRecord(record.session)
  if (frontMatter === null || status === null || session === null || typeof session.id !== 'string' || typeof session.seq !== 'number') return null
  return {
    text: record.text,
    path: record.path,
    hash: record.hash,
    baseHash: nullableStringOf(record.baseHash),
    frontMatter,
    status,
    session: { id: session.id, seq: session.seq, title: nullableStringOf(session.title) },
  }
}

export function decodeHandoffConfirm(value: unknown): HandoffConfirmValue | null {
  const record = asRecord(value)
  if (record === null
    || typeof record.path !== 'string'
    || typeof record.hash !== 'string'
    || typeof record.handoffId !== 'string'
    || typeof record.bytes !== 'number'
    || typeof record.lines !== 'number'
    || typeof record.message !== 'string') return null
  const frontMatter = frontMatterOf(record.frontMatter)
  if (frontMatter === null) return null
  return {
    path: record.path,
    hash: record.hash,
    handoffId: record.handoffId,
    archived: nullableStringOf(record.archived),
    bytes: record.bytes,
    lines: record.lines,
    frontMatter,
    message: record.message,
  }
}

function suggestionLevelOf(value: unknown): HandoffSuggestionLevel | null {
  return value === 'none' || value === 'watch' || value === 'handoff' ? value : null
}

function suggestionReasonOf(value: unknown): HandoffSuggestionReason | null {
  return value === 'healthy'
    || value === 'unknown'
    || value === 'pressure'
    || value === 'shrink'
    || value === 'cooldown'
    || value === 'dismissed'
    || value === 'unavailable' ? value : null
}

function suggestionIsConsistentOf(active: boolean, level: HandoffSuggestionLevel, reason: HandoffSuggestionReason): boolean {
  if (!active) return true
  if (level === 'none') return false
  return reason === 'pressure' || reason === 'shrink'
}

export function decodeHandoffSuggestion(value: unknown): HandoffSuggestionValue | null {
  const record = asRecord(value)
  if (record === null
    || typeof record.active !== 'boolean'
    || typeof record.seq !== 'number'
    || !Number.isFinite(record.seq)
    || typeof record.shrink !== 'boolean'
    || typeof record.cooldownRemaining !== 'number'
    || !Number.isFinite(record.cooldownRemaining)) return null
  const level = suggestionLevelOf(record.level)
  const reason = suggestionReasonOf(record.reason)
  const pressure = record.pressurePct ?? null
  if (level === null || reason === null) return null
  if (!suggestionIsConsistentOf(record.active, level, reason)) return null
  if (pressure !== null && (typeof pressure !== 'number' || !Number.isFinite(pressure))) return null
  return {
    active: record.active,
    level,
    reason,
    seq: record.seq,
    pressurePct: pressure,
    shrink: record.shrink,
    cooldownRemaining: record.cooldownRemaining,
  }
}

export async function fetchHandoffStatus(sessionId: string, expectedHash?: string | null): Promise<HandoffStatusValue> {
  const envelope = await postHandoff({ action: 'status', sessionId, ...expectedHash === undefined ? {} : { expectedHash } })
  const value = decodeHandoffStatus(envelope.value)
  if (value === null) throw malformedOf('status')
  return value
}

export async function fetchHandoffDraft(sessionId: string): Promise<HandoffDraftValue> {
  const envelope = await postHandoff({ action: 'draft', sessionId })
  const value = decodeHandoffDraft(envelope.value)
  if (value === null) throw malformedOf('draft')
  return value
}

export async function fetchHandoffConfirm(input: {
  sessionId: string
  markdown: string
  baseHash: string | null
}): Promise<HandoffConfirmValue> {
  const envelope = await postHandoff({ action: 'confirm', ...input })
  const value = decodeHandoffConfirm(envelope.value)
  if (value === null) throw malformedOf('confirm')
  return value
}

export async function fetchHandoffSuggestion(sessionId: string): Promise<HandoffSuggestionValue> {
  const envelope = await postHandoff({ action: 'suggestion', sessionId })
  const value = decodeHandoffSuggestion(envelope.value)
  if (value === null) throw malformedOf('suggestion')
  return value
}

export async function fetchHandoffDismiss(sessionId: string): Promise<HandoffSuggestionValue> {
  const envelope = await postHandoff({ action: 'dismiss', sessionId })
  const value = decodeHandoffSuggestion(envelope.value)
  if (value === null) throw malformedOf('dismiss')
  return value
}
