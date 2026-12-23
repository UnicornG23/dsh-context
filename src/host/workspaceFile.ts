import { lstat, readFile } from 'node:fs/promises'
import type { Stats } from 'node:fs'
import { join } from 'node:path'
import { handoffHash } from '../shared/handoff'

export interface WorkspaceFileState {
  text: string
  hash: string
  mtime: number
}

export class WorkspaceFileError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'WorkspaceFileError'
  }
}

export async function lstatOrNull(target: string): Promise<Stats | null> {
  try {
    return await lstat(target)
  } catch (err) {
    if ((err as { code?: unknown }).code === 'ENOENT') return null
    throw err
  }
}

export async function readWorkspaceFile(workspace: string, fileName: string): Promise<WorkspaceFileState | null> {
  const target = join(workspace, fileName)
  const info = await lstatOrNull(target)
  if (info === null) return null
  const message = `${fileName} must be a regular file inside the workspace.`
  if (info.isSymbolicLink() || !info.isFile()) throw new WorkspaceFileError(message)
  const text = await readFile(target, 'utf8')
  return { text, hash: handoffHash(text), mtime: info.mtimeMs }
}
