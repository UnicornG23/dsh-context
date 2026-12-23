import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { fakeCtx, connectionOf, postJson, type FakeCtx, type FakeRoute } from './ctx'
import { HANDOFF_ROUTE, watchHandoffRoute, type HandoffRouteOptions } from '../../../src/host/handoff'

export const NOW = new Date(2026, 11, 21, 10, 11, 12)

const roots: string[] = []

export async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join('.tmp', 'dsh-context-handoff-'))
  roots.push(dir)
  return resolve(dir)
}

export async function outsideDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-context-handoff-'))
  roots.push(dir)
  return resolve(dir)
}

export async function cleanupHandoffDirs(): Promise<void> {
  for (const dir of roots.splice(0)) await rm(dir, { recursive: true, force: true })
}

export function markdown(over: { title?: string; goal?: string; done?: string; nextAction?: string; extra?: string } = {}): string {
  return [
    `# HANDOFF — ${over.title ?? 'Ship it'}`,
    '',
    '## Goal',
    over.goal ?? 'Ship the handoff save point.',
    '',
    '## State',
    'In progress.',
    '',
    '## Done',
    over.done ?? '- `src/host/handoff.ts` added',
    '',
    '## Verified',
    '- Not run: manual check',
    '',
    '## Decisions',
    '',
    '## Blockers & Assumptions',
    '',
    '## Next action (single)',
    over.nextAction ?? 'Run the handoff tests.',
    '',
    '## Do not',
    '- Do not edit the profile',
    '',
    '## Pointers',
    '- `src/host/handoff.ts`',
    ...over.extra === undefined ? [] : [over.extra],
    '',
  ].join('\n')
}

export interface SessionOptions {
  workspace?: string
  id?: string
  title?: string
  cursor?: number
  events?: unknown[]
  header?: Record<string, unknown> | null
  dispose?: boolean
}

export function observationOf(options: SessionOptions = {}): { obs: Record<string, unknown>; disposed: () => number } {
  let disposed = 0
  const header = options.header === undefined
    ? { id: options.id ?? 'sess-1', cwd: options.workspace, title: options.title ?? 'Handoff work' }
    : options.header
  const obs: Record<string, unknown> = {
    header,
    events: options.events ?? [],
    ...options.cursor === undefined ? {} : { cursor: options.cursor },
    ...options.dispose === false ? {} : { [Symbol.dispose]() { disposed += 1 } },
  }
  return { obs, disposed: () => disposed }
}

export interface Armed {
  fake: FakeCtx
  captured: FakeRoute
  call(body?: unknown): Promise<Record<string, unknown>>
}

export function armed(
  observe: unknown,
  route: HandoffRouteOptions = {},
  serviceGetters?: Record<string, () => unknown>,
  projections?: unknown,
): Armed {
  const fake = fakeCtx({
    connection: connectionOf(),
    sessionQuery: { observeSession: observe },
  }, {
    ...serviceGetters === undefined ? {} : { serviceGetters },
    ...projections === undefined ? {} : { sessionProjections: projections },
  })
  watchHandoffRoute(fake.ctx, route)
  assert.ok(fake.captured.fetch !== undefined)
  return {
    fake,
    captured: fake.captured,
    call: async (body?: unknown) => postJson(fake.captured, HANDOFF_ROUTE, body),
  }
}

export function valueOf(response: Record<string, unknown>): Record<string, unknown> {
  assert.equal(response.ok, true, JSON.stringify(response))
  return response.value as Record<string, unknown>
}
