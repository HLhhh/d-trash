import { constants } from 'node:fs'
import { lstat, mkdir, open, rename, rmdir, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout } from 'node:timers/promises'
import type { HomeResolver, OperationLogSink } from './ports.js'
import type { SessionId } from '@deepseek-ai/dsh-session/types'

export type TrashAction = 'trashSession' | 'restoreSession' | 'removeFromTrash' | 'emptyTrash' | 'startup' | 'recovery' | 'log-rotate' | 'distill'

export interface OperationRecord {
  ts: string
  action: TrashAction
  sessionId: SessionId | null
  stage: string
  result: string
  reason: string | null
}

// Fixed policy, independent of the Host environment. KEEP counts archives,
// in addition to the active file. A whole record may overshoot MAX_BYTES.
export const MAX_BYTES = 4 * 1024 * 1024
export const KEEP = 3

// Share queues across service instances in this process. O_APPEND prevents
// overwrite; rotation never truncates a file, including an already-open inode.
const writers = new Map<string, Promise<void>>()
const describe = (reason: unknown): string => {
  try { return String(reason) } catch { return 'Unprintable operation error' }
}
const regular = async (file: string, isCanonicalPath: (path: string) => Promise<boolean>) => {
  const info = await lstat(file, { bigint: true }).catch(error => {
    if (error.code === 'ENOENT') return undefined
    throw error
  })
  if (info && (!info.isFile() || !await isCanonicalPath(file))) {
    throw new Error(`Operation log must be a canonical regular file: ${file}`)
  }
  return info
}
const rotationRecord = (stage: string, result: string, reason: string): OperationRecord => ({
  ts: new Date().toISOString(), action: 'log-rotate', sessionId: null, stage, result, reason,
})

/** Best effort only: neither discovery, I/O, nor the fallback logger may throw. */
export class OperationLog implements OperationLogSink {
  private home?: string

  constructor(private readonly locateHome: HomeResolver,
    private readonly fallback: (line: string) => void,
    private readonly isCanonicalPath: (path: string) => Promise<boolean>) {}

  /** Capture stat's home before a purge can rename/remove its source. */
  async prepare(id?: SessionId): Promise<void> {
    try { this.home ??= await this.locateHome(id) } catch { /* write retries and reports the failure */ }
  }

  private degrade(record: OperationRecord, error: unknown): void {
    try { this.fallback(JSON.stringify({ ...record, logError: describe(error) })) } catch { /* best effort */ }
  }

  private async append(file: string, record: OperationRecord): Promise<void> {
    const line = Buffer.from(JSON.stringify(record) + '\n', 'utf8')
    // Other processes can rename/create the active path between lstat/open.
    // Retry only before writing, so a successful append is never duplicated.
    for (let attempt = 0; ; attempt++) {
      try {
        const before = await regular(file, this.isCanonicalPath)
        const posixFlags = process.platform === 'win32' ? 0 : constants.O_NOFOLLOW | constants.O_NONBLOCK
        const handle = await open(file, constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND
          | (before ? 0 : constants.O_EXCL) | posixFlags, 0o600)
        try {
          const held = await handle.stat({ bigint: true })
          const current = await regular(file, this.isCanonicalPath)
          if (!held.isFile() || !current || held.ino !== current.ino || held.dev !== current.dev) {
            const error = new Error('Operation log identity changed') as NodeJS.ErrnoException
            error.code = 'ELOGMOVED'
            throw error
          }
          await handle.chmod(0o600)
          // One write per JSONL record: do not split large records into the
          // appendFile helper's chunks, which other processes could interleave.
          const { bytesWritten } = await handle.write(line)
          if (bytesWritten !== line.length) throw new Error('Incomplete operation log write')
        } finally { await handle.close() }
        return
      } catch (error) {
        if (attempt >= 24 || !['ENOENT', 'EEXIST', 'ELOGMOVED'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
        await setTimeout(20)
      }
    }
  }

  private async rotate(file: string): Promise<void> {
    const before = await regular(file, this.isCanonicalPath)
    if (!before || before.size <= BigInt(MAX_BYTES)) return
    // Only rotation needs this cooperative cross-process guard. Appends may
    // still finish through old handles after rename, so this is NOT a
    // cross-process append/rotation transaction. Never steal a stale guard.
    const guard = `${file}.rotate`
    let acquired = false
    let stage = 'guard'
    try {
      for (let attempt = 0; ; attempt++) {
        try { await mkdir(guard, { mode: 0o700 }); acquired = true; break }
        catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || attempt >= 24) throw error
          await setTimeout(20)
        }
      }
      // A competing rotator may already have replaced the oversized file.
      const current = await regular(file, this.isCanonicalPath)
      if (!current || current.size <= BigInt(MAX_BYTES)) return
      // Validate ALL archive paths before deleting or renaming anything.
      stage = 'validate'
      for (let i = 1; i <= KEEP; i++) await regular(`${file}.${i}`, this.isCanonicalPath)
      stage = `delete:${KEEP}`
      const oldest = await regular(`${file}.${KEEP}`, this.isCanonicalPath)
      if (oldest) await unlink(`${file}.${KEEP}`)
      for (let i = KEEP - 1; i >= 0; i--) {
        const source = i === 0 ? file : `${file}.${i}`
        stage = `rename:${i}->${i + 1}`
        if (await regular(source, this.isCanonicalPath)) await rename(source, `${file}.${i + 1}`)
      }
      stage = 'create:0'
      await this.append(file, rotationRecord('complete', 'ok',
        `trash.log -> trash.log.1; archives=1..${KEEP}; evicted=${oldest ? `trash.log.${KEEP}` : 'none'}; MAX_BYTES=${MAX_BYTES}`))
    } catch (error) {
      this.degrade(rotationRecord(stage, 'failed', `archives=1..${KEEP}; ${describe(error)}`), error)
      throw error
    } finally {
      if (acquired) {
        try { await rmdir(guard) }
        catch (error) { this.degrade(rotationRecord('guard-release', 'failed', guard), error); throw error }
      }
    }
  }

  async write(action: TrashAction, sessionId: SessionId | null, stage: string,
    result: string, reason: unknown = null): Promise<void> {
    const record: OperationRecord = { ts: new Date().toISOString(), action, sessionId, stage, result,
      reason: reason === null || reason === undefined ? null : describe(reason) }
    try {
      this.home ??= await this.locateHome(sessionId ?? undefined)
      const home = this.home
      const file = join(home, 'logs', 'trash.log')
      const previous = writers.get(file) ?? Promise.resolve()
      const writing = previous.then(async () => {
        if (!await this.isCanonicalPath(home)) throw new Error('Unsafe operation log home')
        const directory = join(home, 'logs')
        await mkdir(directory, { recursive: true, mode: 0o700 })
        if (!await this.isCanonicalPath(directory) || !(await lstat(directory)).isDirectory()) {
          throw new Error('Unsafe operation log directory')
        }
        await this.rotate(file)
        await this.append(file, record)
      })
      const settled = writing.catch(() => {})
      writers.set(file, settled)
      try { await writing } finally {
        if (writers.get(file) === settled) writers.delete(file)
      }
    } catch (error) { this.degrade(record, error) }
  }
}
