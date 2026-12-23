import { mkdtemp, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'

export interface ToolLike {
  name: string
  description: string
  parameters: Record<string, unknown>
  output: { schema: Record<string, unknown>; render: (args: unknown, value: { text?: unknown }) => unknown }
  execute: (args: unknown, exec: unknown) => Promise<{ ok: boolean; text: string }>
}

const roots: string[] = []

export async function toolWorkspace(prefix: string): Promise<string> {
  const dir = await mkdtemp(join('.tmp', prefix))
  roots.push(dir)
  return resolve(dir)
}

export async function cleanupToolWorkspaces(): Promise<void> {
  for (const dir of roots.splice(0)) await rm(dir, { recursive: true, force: true })
}
