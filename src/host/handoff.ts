import { constants } from 'node:fs'
import { copyFile, mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { join, resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { stringOf } from '../shared/decode'
import type { GaugeHealth } from '../shared/gauge'
import { gaugeThresholdsOf, readGaugeSettings, type GaugeSettings } from '../shared/gaugeConfig'
import {
  HANDOFF_SUGGESTION_MEMORY_LIMIT,
  dismissHandoffSuggestion,
  handoffSuggestionStateOf,
  handoffSuggestionUnavailable,
  type HandoffSuggestionMemory,
  type HandoffSuggestionValue,
} from '../shared/handoffSuggestion'
import { MEMORY_FILE_NAME } from '../shared/memoryIndex'
import {
  HANDOFF_ARCHIVE_DIR,
  HANDOFF_DRAFT_FILE_NAME,
  HANDOFF_FILE_NAME,
  buildHandoffDraft,
  completeHandoff,
  handoffBytes,
  handoffCoreLineCount,
  handoffHash,
  handoffMetaOf,
  handoffStartMessage,
  parseHandoff,
  serializeHandoff,
  type HandoffConfirmValue,
  type HandoffDraftValue,
  type HandoffStatusValue,
} from '../shared/handoff'
import { gaugeReadingOf } from './agentSignal'
import type { Config } from './config'
import { asRecord } from './record'
import { failure, mountPostRoute, readBody, reply } from './postRoute'
import type { SuggestionMemoryStore } from './suggestionStore'
import { WorkspaceFileError, lstatOrNull, readWorkspaceFile, type WorkspaceFileState } from './workspaceFile'

export const HANDOFF_ROUTE = '/api/dsh-context/handoff'

export interface GitState {
  head?: string
  dirty?: boolean
}

type GitRunner = (args: readonly string[], cwd: string) => Promise<string>

export interface HandoffRouteOptions {
  now?: () => Date
  git?: (workspace: string) => Promise<GitState>
  random?: () => string
  config?: Config
  suggestionMemoryStore?: SuggestionMemoryStore
}

class HandoffRouteError extends Error {
  constructor(readonly code: string, message: string, readonly extra: Record<string, unknown> = {}) {
    super(message)
    this.name = 'HandoffRouteError'
  }
}

function routeError(code: string, message: string, extra: Record<string, unknown> = {}): HandoffRouteError {
  return new HandoffRouteError(code, message, extra)
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function runGit(args: readonly string[], cwd: string): Promise<string> {
  return new Promise((resolvePromise, reject) => {
    execFile('git', [...args], { cwd, timeout: 5_000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (error, stdout) => {
      if (error !== null) reject(new Error(error.message))
      else resolvePromise(stdout)
    })
  })
}

export async function readGitState(workspace: string, run: GitRunner = runGit): Promise<GitState> {
  try {
    const head = (await run(['rev-parse', 'HEAD'], workspace)).trim()
    const status = await run(['status', '--porcelain'], workspace)
    return { ...head === '' ? {} : { head }, dirty: status.trim() !== '' }
  } catch {
    return {}
  }
}

function maxSeqOf(events: readonly unknown[]): number {
  let max = 0
  for (const raw of events) {
    const seq = asRecord(raw)?.seq
    if (typeof seq === 'number' && Number.isSafeInteger(seq) && seq > max) max = seq
  }
  return max
}

export function latestUserRequestOf(events: readonly unknown[]): string | undefined {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = asRecord(events[index])
    if (event?.type !== 'user/message') continue
    const message = asRecord(asRecord(event.data)?.message)
    const content = message?.content
    if (!Array.isArray(content)) continue
    for (const block of content) {
      const record = asRecord(block)
      if (record?.type !== 'text') continue
      const text = record.text
      if (typeof text === 'string' && text.trim() !== '') return text
    }
  }
  return undefined
}

function disposeObservation(observation: unknown): void {
  const candidate = observation as { [Symbol.dispose]?: unknown } | null | undefined
  const dispose = candidate?.[Symbol.dispose]
  if (typeof dispose === 'function') (dispose as () => void).call(observation)
}

interface SessionSnapshot {
  id: string
  seq: number
  cwd: string
  title: string | undefined
  lastUser: string | undefined
}

async function sessionSnapshotOf(ctx: Context, sessionId: string): Promise<SessionSnapshot> {
  const query = asRecord(ctx.get('sessionQuery'))
  const observe = query?.observeSession
  if (typeof observe !== 'function') throw routeError('dsh-context/handoff-session', 'Session observation is not available.')
  let observation: unknown
  try {
    observation = await (observe as (id: string, options: unknown) => Promise<unknown>).call(query, sessionId, { projectionMode: 'none' })
  } catch (err) {
    throw routeError('dsh-context/handoff-session', `Cannot read session "${sessionId}": ${messageOf(err)}`)
  }
  try {
    const obs = asRecord(observation)
    const header = asRecord(obs?.header)
    const cwd = stringOf(header?.cwd)
    if (cwd === undefined) throw routeError('dsh-context/handoff-no-workspace', `Cannot resolve a workspace for session "${sessionId}".`)
    const events = Array.isArray(obs?.events) ? obs.events as readonly unknown[] : []
    const cursor = obs?.cursor
    const seq = typeof cursor === 'number' && Number.isSafeInteger(cursor) && cursor >= 0 ? cursor : maxSeqOf(events)
    return {
      id: stringOf(header?.id) ?? sessionId,
      seq,
      cwd,
      title: stringOf(header?.title),
      lastUser: latestUserRequestOf(events),
    }
  } finally {
    disposeObservation(observation)
  }
}

export type HandoffFileState = WorkspaceFileState

export async function readHandoffFile(workspace: string): Promise<HandoffFileState | null> {
  try {
    return await readWorkspaceFile(workspace, HANDOFF_FILE_NAME)
  } catch (err) {
    if (err instanceof WorkspaceFileError) throw routeError('dsh-context/handoff-unsafe-path', err.message)
    throw routeError('dsh-context/handoff-io', `Cannot read HANDOFF.md: ${messageOf(err)}`)
  }
}

export async function readHandoffDraftFile(workspace: string): Promise<HandoffFileState | null> {
  try {
    return await readWorkspaceFile(workspace, HANDOFF_DRAFT_FILE_NAME)
  } catch {
    return null
  }
}

export async function writeHandoffDraftFile(workspace: string, text: string, suffix: string): Promise<void> {
  const target = join(workspace, HANDOFF_DRAFT_FILE_NAME)
  const tmp = join(workspace, `.HANDOFF.draft.${suffix}.tmp`)
  try {
    await writeFile(tmp, text, { encoding: 'utf8', flag: 'wx' })
    await rename(tmp, target)
  } catch (err) {
    /* v8 ignore next 1 */
    await rm(tmp, { force: true }).catch(() => {})
    throw routeError('dsh-context/handoff-write-failed', `Cannot write ${HANDOFF_DRAFT_FILE_NAME}: ${messageOf(err)}`)
  }
}

function statusValueOf(
  workspace: string,
  file: HandoffFileState | null,
  expectedHash: string | null | undefined,
): HandoffStatusValue {
  const meta = file === null ? { handoffId: null, handoffStatus: null, verifiedAt: null } : handoffMetaOf(file.text)
  const hash = file === null ? null : file.hash
  const stale = file !== null && expectedHash !== undefined && hash !== expectedHash
  return {
    path: join(workspace, HANDOFF_FILE_NAME),
    exists: file !== null,
    hash,
    mtime: file === null ? null : file.mtime,
    stale,
    expectedHash: expectedHash ?? null,
    handoffId: meta.handoffId,
    handoffStatus: meta.handoffStatus,
    verifiedAt: meta.verifiedAt,
  }
}

function twoOf(value: number): string {
  return String(value).padStart(2, '0')
}

function archiveStampOf(date: Date): string {
  return `${date.getFullYear()}${twoOf(date.getMonth() + 1)}${twoOf(date.getDate())}-${twoOf(date.getHours())}${twoOf(date.getMinutes())}${twoOf(date.getSeconds())}`
}

function archiveNameOf(date: Date, handoffId: string | null): string {
  const safe = (handoffId ?? 'unknown').replace(/[^A-Za-z0-9._-]/g, '-')
  return `${archiveStampOf(date)}-${safe}.md`
}

async function ensureArchiveDir(workspace: string): Promise<string> {
  let current = workspace
  for (const segment of HANDOFF_ARCHIVE_DIR.split('/')) {
    current = join(current, segment)
    const info = await lstatOrNull(current)
    if (info === null) {
      await mkdir(current)
      continue
    }
    if (info.isSymbolicLink() || !info.isDirectory()) throw routeError('dsh-context/handoff-unsafe-path', 'The handoff archive path must stay inside the workspace.')
  }
  return current
}

async function archiveCurrentFile(workspace: string, text: string, date: Date): Promise<string> {
  try {
    const dir = await ensureArchiveDir(workspace)
    const meta = handoffMetaOf(text)
    const base = archiveNameOf(date, meta.handoffId)
    let attempt = 0
    for (;;) {
      const name = attempt === 0 ? base : base.replace(/\.md$/, `-${String(attempt)}.md`)
      try {
        await copyFile(join(workspace, HANDOFF_FILE_NAME), join(dir, name), constants.COPYFILE_EXCL)
        return join(dir, name)
      } catch (err) {
        if ((err as { code?: unknown }).code === 'EEXIST') {
          attempt += 1
          continue
        }
        throw err
      }
    }
  } catch (err) {
    if (err instanceof HandoffRouteError) throw err
    throw routeError('dsh-context/handoff-io', `Cannot archive HANDOFF.md: ${messageOf(err)}`)
  }
}

async function writeAtomic(workspace: string, text: string, suffix: string): Promise<void> {
  const target = join(workspace, HANDOFF_FILE_NAME)
  const tmp = join(workspace, `.HANDOFF.${suffix}.tmp`)
  try {
    await writeFile(tmp, text, { encoding: 'utf8', flag: 'wx' })
    await rename(tmp, target)
  } catch (err) {
    /* v8 ignore next 1 */
    await rm(tmp, { force: true }).catch(() => {})
    throw routeError('dsh-context/handoff-write-failed', `Cannot write HANDOFF.md: ${messageOf(err)}`)
  }
}

function hashOf(value: unknown, field: string): string | null | undefined {
  if (value === undefined) return undefined
  if (value === null) return null
  if (typeof value === 'string' && value !== '' && value.length <= 128) return value
  throw routeError('dsh-context/bad-request', `${field} must be a string of at most 128 characters, or null`)
}

interface LiveSuggestionSource {
  health: GaugeHealth
  seq: number
  cooldown: number
}

function liveSessionOf(ctx: Context, sessionId: string): unknown {
  const sessions = asRecord(ctx.get('sessions'))
  const get = sessions?.get
  if (typeof get !== 'function') return undefined
  try {
    return (get as (id: string) => unknown).call(sessions, sessionId)
  } catch {
    return undefined
  }
}

function liveSuggestionSourceOf(ctx: Context, sessionId: string, settings: GaugeSettings): LiveSuggestionSource | null {
  const session = asRecord(liveSessionOf(ctx, sessionId))
  if (session === null) return null
  try {
    const meter = asRecord(ctx.get('tokenMeter'))
    if (meter === null || typeof meter.contextPressure !== 'function') return null
    if (asRecord(session.header)?.origin === 'subagent') return null
    const rawSeq = session.seq
    if (typeof rawSeq !== 'number' || !Number.isFinite(rawSeq) || rawSeq < 0) return null
    const pressure = meter.contextPressure as (input: unknown) => { pressureTokens?: number; contextWindow?: number } | undefined
    const projections = (ctx as unknown as { sessionProjections?: unknown }).sessionProjections
    const health = gaugeReadingOf(
      session,
      { contextPressure: input => pressure.call(meter, input) },
      projections as Parameters<typeof gaugeReadingOf>[2],
      gaugeThresholdsOf(settings),
    ).health
    return { health, seq: rawSeq, cooldown: settings.suggestionCooldownSeqs }
  } catch {
    return null
  }
}

function rememberSuggestion(
  map: Map<string, HandoffSuggestionMemory>,
  sessionId: string,
  memory: HandoffSuggestionMemory | null,
): void {
  map.delete(sessionId)
  if (memory === null) return
  map.set(sessionId, memory)
  if (map.size > HANDOFF_SUGGESTION_MEMORY_LIMIT) map.delete(map.keys().next().value as string)
}

function withLock<T>(locks: Map<string, Promise<void>>, key: string, task: () => Promise<T>): Promise<T> {
  const previous = locks.get(key) ?? Promise.resolve()
  const run = previous.then(task)
  const tail = run.then(() => {}, () => {})
  locks.set(key, tail)
  void tail.then(() => {
    if (locks.get(key) === tail) locks.delete(key)
  })
  return run
}

export function watchHandoffRoute(ctx: Context, options: HandoffRouteOptions = {}): void {
  const nowOf = options.now ?? (() => new Date())
  const gitOf = options.git ?? readGitState
  const randomOf = options.random ?? (() => randomBytes(6).toString('hex'))
  const locks = new Map<string, Promise<void>>()
  const suggestions = new Map<string, HandoffSuggestionMemory>()
  const store = options.suggestionMemoryStore
  const remember = (sessionId: string, memory: HandoffSuggestionMemory | null): void => {
    const previous = suggestions.get(sessionId) ?? null
    rememberSuggestion(suggestions, sessionId, memory)
    if (store === undefined || previous === memory) return
    try {
      store.save([...suggestions.entries()])
    } catch {}
  }
  if (store !== undefined) {
    try {
      for (const [sessionId, memory] of store.load()) rememberSuggestion(suggestions, sessionId, memory)
    } catch {}
  }
  const sourceOf = (sessionId: string): LiveSuggestionSource | null =>
    liveSuggestionSourceOf(ctx, sessionId, readGaugeSettings(options.config))

  const suggestion = (sessionId: string): HandoffSuggestionValue => {
    const source = sourceOf(sessionId)
    if (source === null) return handoffSuggestionUnavailable()
    const next = handoffSuggestionStateOf(source.health, source.seq, suggestions.get(sessionId) ?? null, source.cooldown)
    remember(sessionId, next.memory)
    return next.value
  }

  const dismiss = (sessionId: string): HandoffSuggestionValue => {
    const source = sourceOf(sessionId)
    if (source === null) return handoffSuggestionUnavailable()
    const current = handoffSuggestionStateOf(source.health, source.seq, suggestions.get(sessionId) ?? null, source.cooldown)
    if (current.memory === null) {
      remember(sessionId, null)
      return current.value
    }
    const memory = dismissHandoffSuggestion(current.memory, source.seq)
    remember(sessionId, memory)
    return handoffSuggestionStateOf(source.health, source.seq, memory, source.cooldown).value
  }

  const status = async (sessionId: string, expectedHash: string | null | undefined): Promise<HandoffStatusValue> => {
    const session = await sessionSnapshotOf(ctx, sessionId)
    const workspace = resolve(session.cwd)
    return statusValueOf(workspace, await readHandoffFile(workspace), expectedHash)
  }

  const draft = async (sessionId: string): Promise<HandoffDraftValue> => {
    const session = await sessionSnapshotOf(ctx, sessionId)
    const workspace = resolve(session.cwd)
    const file = await readHandoffFile(workspace)
    const modelDraft = await readHandoffDraftFile(workspace)
    if (modelDraft !== null) {
      const parsed = parseHandoff(modelDraft.text)
      if (parsed.ok) {
        return {
          text: modelDraft.text,
          path: join(workspace, HANDOFF_FILE_NAME),
          hash: handoffHash(modelDraft.text),
          baseHash: file === null ? null : file.hash,
          frontMatter: parsed.doc.frontMatter,
          status: statusValueOf(workspace, file, undefined),
          session: { id: session.id, seq: session.seq, title: session.title ?? null },
        }
      }
    }
    let git: GitState
    try {
      git = await gitOf(workspace)
    } catch {
      git = {}
    }
    const built = buildHandoffDraft({
      sessionId: session.id,
      seq: session.seq,
      now: nowOf(),
      workspace,
      ...session.title === undefined ? {} : { title: session.title },
      ...session.lastUser === undefined ? {} : { lastUser: session.lastUser },
      ...git.head === undefined ? {} : { gitHead: git.head },
      ...git.dirty === undefined ? {} : { gitDirty: git.dirty },
    })
    return {
      text: built.text,
      path: join(workspace, HANDOFF_FILE_NAME),
      hash: handoffHash(built.text),
      baseHash: file === null ? null : file.hash,
      frontMatter: built.frontMatter,
      status: statusValueOf(workspace, file, undefined),
      session: { id: session.id, seq: session.seq, title: session.title ?? null },
    }
  }

  const confirm = async (sessionId: string, markdown: string, baseHash: string | null): Promise<HandoffConfirmValue> => {
    const session = await sessionSnapshotOf(ctx, sessionId)
    const workspace = resolve(session.cwd)
    const now = nowOf()
    const completed = completeHandoff(markdown, { sessionId: session.id, seq: session.seq, now, workspace })
    const parsed = parseHandoff(completed)
    if (!parsed.ok) throw routeError('dsh-context/handoff-invalid', 'HANDOFF.md validation failed.', { issues: parsed.issues })
    const doc = parsed.doc
    const finalText = serializeHandoff(doc)
    const hash = handoffHash(finalText)
    return await withLock(locks, workspace, async () => {
      const current = await readHandoffFile(workspace)
      const currentHash = current === null ? null : current.hash
      if (currentHash !== baseHash) {
        throw routeError(
          'dsh-context/handoff-conflict',
          'HANDOFF.md changed since the draft was created; regenerate the draft before writing.',
          { currentHash, baseHash },
        )
      }
      const archived = current === null ? null : await archiveCurrentFile(workspace, current.text, now)
      await writeAtomic(workspace, finalText, randomOf())
      const previous = suggestions.get(sessionId)
      const cooldownSeq = sourceOf(sessionId)?.seq ?? session.seq
      remember(sessionId, {
        active: false,
        level: previous?.level ?? 'watch',
        lastSeq: cooldownSeq,
        dismissed: true,
      })
      const path = join(workspace, HANDOFF_FILE_NAME)
      const memoryFile = await readWorkspaceFile(workspace, MEMORY_FILE_NAME).catch(() => null)
      const memoryPath = memoryFile === null ? null : join(workspace, MEMORY_FILE_NAME)
      return {
        path,
        hash,
        handoffId: doc.frontMatter.handoff_id,
        archived,
        bytes: handoffBytes(finalText),
        lines: handoffCoreLineCount(finalText),
        frontMatter: doc.frontMatter,
        message: handoffStartMessage({
          path,
          handoffId: doc.frontMatter.handoff_id,
          hash,
          title: doc.title,
          goal: doc.goal,
          state: doc.state,
          nextAction: doc.nextAction,
          ...memoryPath === null ? {} : { memoryPath },
        }),
      }
    })
  }

  mountPostRoute({
    ctx,
    deps: ['connection', 'sessionQuery'],
    path: HANDOFF_ROUTE,
    label: 'dsh-context: handoff route',
    handler: () => async (request: Request): Promise<Response> => {
      const read = await readBody(request)
      if (!read.ok) return read.response
      const body = asRecord(read.body)
      if (body === null) return failure('dsh-context/bad-request', 'body must be a JSON object')
      try {
        const sessionId = stringOf(body.sessionId)
        if (sessionId === undefined) throw routeError('dsh-context/bad-request', 'sessionId is required')
        if (body.action === 'status') return reply({ ok: true, value: await status(sessionId, hashOf(body.expectedHash, 'expectedHash')) })
        if (body.action === 'draft') return reply({ ok: true, value: await draft(sessionId) })
        if (body.action === 'suggestion') return reply({ ok: true, value: suggestion(sessionId) })
        if (body.action === 'dismiss') return reply({ ok: true, value: dismiss(sessionId) })
        if (body.action === 'confirm') {
          const markdown = body.markdown
          if (typeof markdown !== 'string' || markdown.trim() === '') throw routeError('dsh-context/bad-request', 'markdown must be a non-empty string')
          const baseHash = hashOf(body.baseHash, 'baseHash')
          if (baseHash === undefined) throw routeError('dsh-context/bad-request', 'baseHash is required')
          return reply({ ok: true, value: await confirm(sessionId, markdown, baseHash) })
        }
        throw routeError('dsh-context/bad-request', 'action must be status, draft, confirm, suggestion, or dismiss')
      } catch (err) {
        if (err instanceof HandoffRouteError) return reply({ ok: false, error: { code: err.code, message: err.message, ...err.extra } })
        return failure('gateway/internal', messageOf(err))
      }
    },
  })
}
