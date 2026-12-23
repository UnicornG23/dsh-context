export const HANDOFF_FILE_NAME = 'HANDOFF.md'

export const HANDOFF_DRAFT_FILE_NAME = 'HANDOFF.draft.md'

export const HANDOFF_ARCHIVE_DIR = '.dsh/handoff/archive'

export const HANDOFF_VERSION = 1

export const HANDOFF_CORE_MAX_LINES = 30

export const HANDOFF_MAX_BYTES = 8192

export const HANDOFF_STATUSES = ['draft', 'confirmed', 'stale', 'archived'] as const

export type HandoffStatusName = typeof HANDOFF_STATUSES[number]

export const HANDOFF_SECTION_TITLES = [
  'Goal',
  'State',
  'Done',
  'Verified',
  'Decisions',
  'Blockers & Assumptions',
  'Next action (single)',
  'Do not',
  'Pointers',
] as const

export type HandoffSectionKey = 'goal' | 'state' | 'done' | 'verified' | 'decisions' | 'blockers' | 'nextAction' | 'doNot' | 'pointers'

const SECTION_KEYS: readonly HandoffSectionKey[] = ['goal', 'state', 'done', 'verified', 'decisions', 'blockers', 'nextAction', 'doNot', 'pointers']

const SECTION_TITLES: Record<HandoffSectionKey, string> = {
  goal: 'Goal',
  state: 'State',
  done: 'Done',
  verified: 'Verified',
  decisions: 'Decisions',
  blockers: 'Blockers & Assumptions',
  nextAction: 'Next action (single)',
  doNot: 'Do not',
  pointers: 'Pointers',
}

const SECTION_ALIASES: Record<string, HandoffSectionKey | undefined> = {
  'goal': 'goal',
  'state': 'state',
  'done': 'done',
  'verified': 'verified',
  'decisions': 'decisions',
  'blockers & assumptions': 'blockers',
  'blockers': 'blockers',
  'next action (single)': 'nextAction',
  'next action': 'nextAction',
  'do not': 'doNot',
  'pointers': 'pointers',
}

export interface HandoffFrontMatter {
  handoff_version: number
  handoff_id: string
  source_session: string
  source_seq: number
  created_at: string
  status: HandoffStatusName
  workspace?: string
  git_head?: string
  git_dirty?: boolean
  verified_at?: string
}

export interface HandoffDoc {
  frontMatter: HandoffFrontMatter
  title: string
  goal: string
  state: string
  done: string[]
  verified: string[]
  decisions: string[]
  blockers: string[]
  nextAction: string
  doNot: string[]
  pointers: string[]
}

export interface HandoffIssue {
  code: string
  message: string
}

export type HandoffParseResult = { ok: true; doc: HandoffDoc } | { ok: false; issues: HandoffIssue[] }

export interface HandoffSecretHit {
  code: string
  line: number
}

export interface HandoffMeta {
  handoffId: string | null
  handoffStatus: HandoffStatusName | null
  verifiedAt: string | null
}

export interface HandoffDraftInput {
  sessionId: string
  seq: number
  title?: string
  now: Date
  workspace?: string
  gitHead?: string
  gitDirty?: boolean
  lastUser?: string
}

export interface HandoffDraft {
  text: string
  frontMatter: HandoffFrontMatter
}

export interface HandoffCompletion {
  sessionId: string
  seq: number
  now: Date
  workspace?: string
}

export interface HandoffStartInput {
  path: string
  handoffId: string
  hash: string
  title?: string
  goal?: string
  state?: string
  nextAction?: string
  memoryPath?: string
}

export interface HandoffStatusValue {
  path: string
  exists: boolean
  hash: string | null
  mtime: number | null
  stale: boolean
  expectedHash: string | null
  handoffId: string | null
  handoffStatus: HandoffStatusName | null
  verifiedAt: string | null
}

export interface HandoffDraftValue {
  text: string
  path: string
  hash: string
  baseHash: string | null
  frontMatter: HandoffFrontMatter
  status: HandoffStatusValue
  session: { id: string; seq: number; title: string | null }
}

export interface HandoffConfirmValue {
  path: string
  hash: string
  handoffId: string
  archived: string | null
  bytes: number
  lines: number
  frontMatter: HandoffFrontMatter
  message: string
}

type FrontEntries = Record<string, string | undefined>

const FRONT_KEYS = [
  'handoff_version',
  'handoff_id',
  'source_session',
  'source_seq',
  'created_at',
  'status',
  'workspace',
  'git_head',
  'git_dirty',
  'verified_at',
] as const

const SECRET_PATTERNS: readonly { code: string; pattern: RegExp }[] = [
  { code: 'api-key', pattern: /\bsk-[A-Za-z0-9_-]{8,}/ },
  { code: 'private-key', pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/ },
  { code: 'pem-block', pattern: /-----BEGIN [A-Z0-9 ]+-----/ },
  { code: 'authorization-header', pattern: /\bAuthorization\s*:/i },
  { code: 'env-assignment', pattern: /^(?:export\s+)?[A-Z][A-Z0-9_]{2,}\s*=\s*\S+/ },
  { code: 'secret-assignment', pattern: /\b(?:api[_-]?key|secret|token|password|passwd|access[_-]?key|private[_-]?key)\s*[:=]\s*["']?[a-z0-9_\-./+]{8,}/i },
  { code: 'github-token', pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/ },
  { code: 'slack-token', pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/ },
  { code: 'aws-access-key', pattern: /\bAKIA[0-9A-Z]{16}\b/ },
  { code: 'jwt', pattern: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/ },
  { code: 'bearer-token', pattern: /\bBearer\s+[A-Za-z0-9._~+/-]{16,}=*/ },
  { code: 'google-api-key', pattern: /\bAIza[0-9A-Za-z_-]{30,}\b/ },
  { code: 'gitlab-token', pattern: /\bglpat-[A-Za-z0-9_-]{16,}\b/ },
]

const PLACEHOLDER_PATTERN = /\bTODO:|<TODO\b/i

const VAGUE_NEXT_ACTION = /\bor\b|或者|看情况|视情况|\b(?:tbd|maybe)\b/i

const EVIDENCE_PATTERN = /`[^`]+`|https?:\/\/|\b(?:evidence|commit|test|tests)\b/i

const NONE_ITEM = /^(?:none|n\/a)\b/i

const SIMPLE_SCALAR = /^[A-Za-z0-9_@./:-]+$/

function normalizeNewlines(text: string): string {
  return text.replace(/\r\n?/g, '\n')
}

function handoffBytesOf(text: string): number {
  return new TextEncoder().encode(text).length
}

export function handoffBytes(text: string): number {
  return handoffBytesOf(text)
}

function scalarOf(value: string): string {
  if (!value.startsWith('"')) return value
  try {
    return JSON.parse(value) as string
  } catch {
    return value
  }
}

interface FrontSplit {
  present: boolean
  entries: FrontEntries
  bad: boolean
  body: string
}

function splitFrontMatter(text: string): FrontSplit {
  const lines = text.split('\n')
  if (lines[0].trim() !== '---') return { present: false, entries: {}, bad: false, body: text }
  let close = -1
  for (let index = 1; index < lines.length; index += 1) {
    if (lines[index].trim() === '---') {
      close = index
      break
    }
  }
  if (close < 0) return { present: false, entries: {}, bad: false, body: text }
  const entries: FrontEntries = {}
  let bad = false
  for (const line of lines.slice(1, close)) {
    if (line.trim() === '') continue
    const match = /^([A-Za-z_][A-Za-z0-9_]*):(?:[ \t]+(.*))?$/.exec(line)
    if (match === null) {
      bad = true
      continue
    }
    entries[match[1]] = scalarOf((match.at(2) ?? '').trim())
  }
  return { present: true, entries, bad, body: lines.slice(close + 1).join('\n') }
}

function isHandoffStatus(value: string): value is HandoffStatusName {
  return (HANDOFF_STATUSES as readonly string[]).includes(value)
}

function isTimestampOf(value: string): boolean {
  return !Number.isNaN(Date.parse(value))
}

function parseFrontMatterEntries(entries: FrontEntries): { frontMatter: HandoffFrontMatter | null; issues: HandoffIssue[] } {
  const issues: HandoffIssue[] = []
  const invalid = (field: string, message: string): void => {
    issues.push({ code: 'invalid-field', message: `Front matter field "${field}" ${message}.` })
  }
  const required = (field: string): string => {
    const value = entries[field]
    if (value !== undefined && value !== '') return value
    issues.push({ code: 'missing-field', message: `Front matter field "${field}" is required.` })
    return ''
  }
  const version = required('handoff_version')
  if (version !== '' && version !== String(HANDOFF_VERSION)) invalid('handoff_version', `must be ${HANDOFF_VERSION}`)
  const handoffId = required('handoff_id')
  if (handoffId !== '' && !/^ho-[A-Za-z0-9-]+$/.test(handoffId)) invalid('handoff_id', 'must match "ho-<date>-<suffix>"')
  const sourceSession = required('source_session')
  const sourceSeqRaw = required('source_seq')
  let sourceSeq = 0
  if (sourceSeqRaw !== '') {
    if (/^[0-9]+$/.test(sourceSeqRaw) && Number.isSafeInteger(Number(sourceSeqRaw))) sourceSeq = Number(sourceSeqRaw)
    else invalid('source_seq', 'must be a non-negative integer')
  }
  const createdAt = required('created_at')
  if (createdAt !== '' && !isTimestampOf(createdAt)) invalid('created_at', 'must be an ISO timestamp')
  const statusRaw = required('status')
  if (statusRaw !== '' && !isHandoffStatus(statusRaw)) invalid('status', 'must be one of draft, confirmed, stale, archived')
  const workspace = entries.workspace
  if (workspace !== undefined && workspace === '') invalid('workspace', 'must not be empty')
  const gitHead = entries.git_head
  if (gitHead !== undefined && gitHead === '') invalid('git_head', 'must not be empty')
  const gitDirty = entries.git_dirty
  if (gitDirty !== undefined && gitDirty !== 'true' && gitDirty !== 'false') invalid('git_dirty', 'must be true or false')
  const verifiedAt = entries.verified_at
  if (verifiedAt !== undefined && !isTimestampOf(verifiedAt)) invalid('verified_at', 'must be an ISO timestamp')
  if (issues.length > 0) return { frontMatter: null, issues }
  return {
    frontMatter: {
      handoff_version: HANDOFF_VERSION,
      handoff_id: handoffId,
      source_session: sourceSession,
      source_seq: sourceSeq,
      created_at: createdAt,
      status: statusRaw as HandoffStatusName,
      ...workspace === undefined ? {} : { workspace },
      ...gitHead === undefined ? {} : { git_head: gitHead },
      ...gitDirty === undefined ? {} : { git_dirty: gitDirty === 'true' },
      ...verifiedAt === undefined ? {} : { verified_at: verifiedAt },
    },
    issues,
  }
}

function sectionKeyOf(label: string): HandoffSectionKey | null {
  const normalized = label.trim().toLowerCase().replace(/\s+/g, ' ')
  return SECTION_ALIASES[normalized] ?? null
}

function emptySections(): Record<HandoffSectionKey, string[]> {
  return { goal: [], state: [], done: [], verified: [], decisions: [], blockers: [], nextAction: [], doNot: [], pointers: [] }
}

interface BodyParse {
  title: string
  sections: Record<HandoffSectionKey, string[]>
  issues: HandoffIssue[]
}

function parseBody(bodyLines: string[]): BodyParse {
  const issues: HandoffIssue[] = []
  const sections = emptySections()
  const seen = new Set<HandoffSectionKey>()
  let title = ''
  let seenContent = false
  let current: HandoffSectionKey | null = null
  for (const line of bodyLines) {
    const h2 = /^##\s+(.+?)\s*$/.exec(line)
    if (h2 !== null) {
      seenContent = true
      const label = h2[1]
      const key = sectionKeyOf(label)
      if (key === null) {
        issues.push({ code: 'unknown-section', message: `Unknown section: ${label}.` })
        current = null
      } else if (seen.has(key)) {
        issues.push({ code: 'duplicate-section', message: `Duplicate section: ${label}.` })
        current = null
      } else {
        seen.add(key)
        current = key
      }
      continue
    }
    if (!seenContent) {
      const trimmed = line.trim()
      if (trimmed === '') continue
      seenContent = true
      const h1 = /^# HANDOFF\s+[—–-]\s+(.+?)\s*$/.exec(trimmed)
      if (h1 !== null) {
        title = h1[1]
        continue
      }
    }
    if (current !== null) sections[current].push(line)
  }
  if (title === '') issues.push({ code: 'title', message: 'The first content line must be "# HANDOFF — <title>".' })
  for (const key of SECTION_KEYS)
    if (!seen.has(key)) issues.push({ code: 'missing-section', message: `Missing section: ${SECTION_TITLES[key]}.` })
  return { title, sections, issues }
}

function listItemsOf(lines: string[]): string[] {
  const items: string[] = []
  for (const raw of lines) {
    const line = raw.trim()
    if (line === '') continue
    const marker = /^[-*+]\s+(.*)$/.exec(line)
    if (marker !== null) {
      items.push(marker[1].trim())
      continue
    }
    if (items.length > 0) {
      items[items.length - 1] = `${items[items.length - 1]} ${line}`
      continue
    }
    items.push(line)
  }
  return items
}

function hasEvidenceOf(item: string): boolean {
  return EVIDENCE_PATTERN.test(item)
}

function isNoneItemOf(item: string): boolean {
  return NONE_ITEM.test(item)
}

export function scanHandoffSecrets(raw: string): HandoffSecretHit[] {
  const lines = normalizeNewlines(raw).split('\n')
  const hits: HandoffSecretHit[] = []
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    for (const { code, pattern } of SECRET_PATTERNS)
      if (pattern.test(line)) hits.push({ code, line: index + 1 })
  }
  return hits
}

export function parseHandoff(raw: string): HandoffParseResult {
  const text = normalizeNewlines(raw)
  const issues: HandoffIssue[] = []
  if (handoffBytesOf(text) > HANDOFF_MAX_BYTES) issues.push({ code: 'size-limit', message: `HANDOFF.md exceeds ${String(HANDOFF_MAX_BYTES)} bytes; shorten the handoff.` })
  const split = splitFrontMatter(text)
  let frontMatter: HandoffFrontMatter | null = null
  if (split.present) {
    if (split.bad) issues.push({ code: 'front-matter', message: 'Front matter contains an invalid line.' })
    const parsedFront = parseFrontMatterEntries(split.entries)
    issues.push(...parsedFront.issues)
    frontMatter = parsedFront.frontMatter
  } else issues.push({ code: 'front-matter', message: 'HANDOFF.md must start with a front matter block delimited by ---.' })
  const bodyLines = split.body.split('\n')
  const coreLines = bodyLines.filter(line => line.trim() !== '').length
  if (coreLines > HANDOFF_CORE_MAX_LINES) issues.push({ code: 'lines-limit', message: `Core summary has ${String(coreLines)} non-empty lines; the limit is ${String(HANDOFF_CORE_MAX_LINES)}.` })
  const body = parseBody(bodyLines)
  issues.push(...body.issues)
  const goal = body.sections.goal.join('\n').trim()
  const state = body.sections.state.join('\n').trim()
  const done = listItemsOf(body.sections.done)
  const verified = listItemsOf(body.sections.verified)
  const decisions = listItemsOf(body.sections.decisions)
  const blockers = listItemsOf(body.sections.blockers)
  const nextAction = body.sections.nextAction.join('\n').trim()
  const doNot = listItemsOf(body.sections.doNot)
  const pointers = listItemsOf(body.sections.pointers)
  if (goal === '') issues.push({ code: 'required-content', message: 'Section "Goal" must not be empty.' })
  if (state === '') issues.push({ code: 'required-content', message: 'Section "State" must not be empty.' })
  if (done.length === 0) issues.push({ code: 'required-content', message: 'Section "Done" needs at least one item; write "- None" when nothing is done.' })
  for (const item of done)
    if (!isNoneItemOf(item) && !hasEvidenceOf(item)) issues.push({ code: 'evidence', message: `Done item needs an evidence pointer: "${clipLine(item, 80)}"` })
  if (verified.length === 0) issues.push({ code: 'required-content', message: 'Section "Verified" needs at least one line; write "Not run: ..." when nothing ran.' })
  if (nextAction === '') issues.push({ code: 'required-content', message: 'Section "Next action (single)" must not be empty.' })
  else if (nextAction.includes('\n')) issues.push({ code: 'next-action-single', message: 'Section "Next action (single)" must contain exactly one line.' })
  else if (VAGUE_NEXT_ACTION.test(nextAction)) issues.push({ code: 'next-action-single', message: 'Section "Next action (single)" must name one concrete action.' })
  if (PLACEHOLDER_PATTERN.test(text)) issues.push({ code: 'placeholder', message: 'Replace TODO placeholders before writing HANDOFF.md.' })
  for (const hit of scanHandoffSecrets(text)) issues.push({ code: 'secret', message: `Sensitive content on line ${String(hit.line)} (${hit.code}); remove or redact it before writing.` })
  if (frontMatter === null) return { ok: false, issues }
  if (issues.length > 0) return { ok: false, issues }
  return {
    ok: true,
    doc: {
      frontMatter,
      title: body.title,
      goal,
      state,
      done,
      verified,
      decisions,
      blockers,
      nextAction,
      doNot,
      pointers,
    },
  }
}

function frontEntriesOf(front: HandoffFrontMatter): FrontEntries {
  return {
    handoff_version: String(front.handoff_version),
    handoff_id: front.handoff_id,
    source_session: front.source_session,
    source_seq: String(front.source_seq),
    created_at: front.created_at,
    status: front.status,
    ...front.workspace === undefined ? {} : { workspace: front.workspace },
    ...front.git_head === undefined ? {} : { git_head: front.git_head },
    ...front.git_dirty === undefined ? {} : { git_dirty: String(front.git_dirty) },
    ...front.verified_at === undefined ? {} : { verified_at: front.verified_at },
  }
}

function yamlScalarOf(value: string): string {
  return SIMPLE_SCALAR.test(value) ? value : JSON.stringify(value)
}

function frontMatterTextOf(entries: FrontEntries): string {
  const lines: string[] = []
  for (const key of FRONT_KEYS) {
    const value = entries[key]
    if (value === undefined) continue
    lines.push(`${key}: ${yamlScalarOf(value)}`)
  }
  return lines.join('\n')
}

function listTextOf(items: string[]): string {
  return items.map(item => `- ${item}`).join('\n')
}

export function serializeHandoff(doc: HandoffDoc): string {
  const body = [
    `# HANDOFF — ${doc.title}`,
    '',
    '## Goal',
    doc.goal,
    '',
    '## State',
    doc.state,
    '',
    '## Done',
    listTextOf(doc.done),
    '',
    '## Verified',
    listTextOf(doc.verified),
    '',
    '## Decisions',
    listTextOf(doc.decisions),
    '',
    '## Blockers & Assumptions',
    listTextOf(doc.blockers),
    '',
    '## Next action (single)',
    doc.nextAction,
    '',
    '## Do not',
    listTextOf(doc.doNot),
    '',
    '## Pointers',
    listTextOf(doc.pointers),
  ].join('\n')
  return `---\n${frontMatterTextOf(frontEntriesOf(doc.frontMatter))}\n---\n\n${body}\n`
}

function clipLine(value: string, max: number): string {
  const flat = value.replace(/\s+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat
}

function dateStampOf(date: Date): string {
  const year = String(date.getFullYear()).padStart(4, '0')
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}${month}${day}`
}

function fnv1a(text: string, seed: number): string {
  let hash = seed >>> 0
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).padStart(8, '0')
}

export function handoffHash(text: string): string {
  return `${fnv1a(text, 0x811c9dc5)}${fnv1a(text, 0x9e3779b9)}`
}

export function newHandoffId(now: Date, sessionId: string, seed = ''): string {
  return `ho-${dateStampOf(now)}-${handoffHash(`${sessionId}\u0000${seed}`).slice(0, 6)}`
}

export function handoffMetaOf(raw: string): HandoffMeta {
  const split = splitFrontMatter(normalizeNewlines(raw))
  const handoffId = split.entries.handoff_id
  const status = split.entries.status
  const verifiedAt = split.entries.verified_at
  return {
    handoffId: handoffId !== undefined && handoffId !== '' ? handoffId : null,
    handoffStatus: status !== undefined && isHandoffStatus(status) ? status : null,
    verifiedAt: verifiedAt !== undefined && verifiedAt !== '' ? verifiedAt : null,
  }
}

function missingOrEmptyOf(value: string | undefined): boolean {
  return value === undefined || value === ''
}

export function completeHandoff(raw: string, completion: HandoffCompletion): string {
  const text = normalizeNewlines(raw)
  const split = splitFrontMatter(text)
  const entries: FrontEntries = { ...split.entries }
  if (missingOrEmptyOf(entries.handoff_version)) entries.handoff_version = String(HANDOFF_VERSION)
  if (missingOrEmptyOf(entries.handoff_id)) entries.handoff_id = newHandoffId(completion.now, completion.sessionId, String(completion.seq))
  entries.source_session = completion.sessionId
  entries.source_seq = String(completion.seq)
  if (missingOrEmptyOf(entries.created_at)) entries.created_at = completion.now.toISOString()
  entries.status = 'confirmed'
  if (missingOrEmptyOf(entries.workspace) && completion.workspace !== undefined) entries.workspace = completion.workspace
  if (entries.workspace === '') delete entries.workspace
  if (entries.git_head === '') delete entries.git_head
  if (entries.git_dirty === '') delete entries.git_dirty
  if (entries.verified_at === '') delete entries.verified_at
  const body = (split.present ? split.body : text).replace(/^\n+/, '').replace(/\s+$/, '')
  const header = `---\n${frontMatterTextOf(entries)}\n---\n`
  return body === '' ? header : `${header}\n${body}\n`
}

const DRAFT_GOAL = 'TODO: Write one verifiable end state for this task.'
const DRAFT_STATE = 'TODO: Write one line: in progress, wrapping up, blocked, or in review.'
const DRAFT_DONE = 'TODO: List completed work with evidence (file path, commit, or passing test)'
const DRAFT_VERIFIED = 'Not run: TODO: Record the test or command run and its result, or say what is still missing'
const DRAFT_DECISIONS = 'TODO: Record a key decision and its reason, or remove this line'
const DRAFT_BLOCKERS = 'TODO: Record an unverified assumption or blocker, or remove this line'
const DRAFT_NEXT_ACTION = 'TODO: Write the single next action a new session can execute first.'
const DRAFT_DO_NOT = 'TODO: List a boundary or trap to avoid, or remove this line'

export function buildHandoffDraft(input: HandoffDraftInput): HandoffDraft {
  const title = clipLine(input.title ?? '', 120) || 'Untitled task'
  const frontMatter: HandoffFrontMatter = {
    handoff_version: HANDOFF_VERSION,
    handoff_id: newHandoffId(input.now, input.sessionId, String(input.seq)),
    source_session: input.sessionId,
    source_seq: input.seq,
    created_at: input.now.toISOString(),
    status: 'draft',
    ...input.workspace === undefined ? {} : { workspace: input.workspace },
    ...input.gitHead === undefined ? {} : { git_head: input.gitHead },
    ...input.gitDirty === undefined ? {} : { git_dirty: input.gitDirty },
  }
  const pointers: string[] = []
  if (input.workspace !== undefined) pointers.push(`Workspace: \`${input.workspace}\``)
  pointers.push(`Source session: \`${input.sessionId}\` (seq ${String(input.seq)})`)
  if (input.gitHead !== undefined || input.gitDirty !== undefined) {
    const head = input.gitHead === undefined ? 'unknown' : `\`${input.gitHead}\``
    const dirty = input.gitDirty === undefined ? 'unknown' : String(input.gitDirty)
    pointers.push(`Git: HEAD ${head}, dirty: ${dirty}`)
  }
  const lastUser = input.lastUser === undefined ? '' : clipLine(input.lastUser, 200)
  if (lastUser !== '') pointers.push(`Last user request: ${lastUser}`)
  const doc: HandoffDoc = {
    frontMatter,
    title,
    goal: DRAFT_GOAL,
    state: DRAFT_STATE,
    done: [DRAFT_DONE],
    verified: [DRAFT_VERIFIED],
    decisions: [DRAFT_DECISIONS],
    blockers: [DRAFT_BLOCKERS],
    nextAction: DRAFT_NEXT_ACTION,
    doNot: [DRAFT_DO_NOT],
    pointers,
  }
  return { text: serializeHandoff(doc), frontMatter }
}

export function handoffStartMessage(input: HandoffStartInput): string {
  const lines = [
    `Please read the handoff file first: ${input.path}`,
    `handoff_id: ${input.handoffId}`,
    `content_hash: ${input.hash}`,
    ...input.title === undefined ? [] : [`Title: ${clipLine(input.title, 240)}`],
    ...input.goal === undefined ? [] : [`Goal: ${clipLine(input.goal, 240)}`],
    ...input.state === undefined ? [] : [`State: ${clipLine(input.state, 240)}`],
    ...input.nextAction === undefined ? [] : [`Next action: ${clipLine(input.nextAction, 240)}`],
    ...input.memoryPath === undefined ? [] : [`Long-term memory: ${clipLine(input.memoryPath, 240)}`],
    'Follow the "Next action (single)" section. If this message and the file disagree, trust the file and ask me before proceeding.',
  ]
  return lines.join('\n')
}

export function handoffCoreLineCount(raw: string): number {
  const split = splitFrontMatter(normalizeNewlines(raw))
  return split.body.split('\n').filter(line => line.trim() !== '').length
}
