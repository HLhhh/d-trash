import { mkdir, lstat, open, realpath, unlink, type FileHandle } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { DistillResult } from './types.js'

export interface DistillSource {
  id: SessionId
  title: string
  createdAt: number
  cwd?: string
  /** Validated persistence home; artifacts must stay outside it. */
  protectedHome?: string
}
/** Structural bridge to rc.5 ManualCompactAgentContext; no task agent/prompt. */
export interface ManualCompactAgentContext {
  session: { id: SessionId }
  options: { provider?: string; model?: string }
  runMaintenance<T>(task: (signal: AbortSignal) => Promise<T>): Promise<T>
}
export type ResolveAgent = (id: SessionId) => Promise<{ agent: ManualCompactAgentContext } | { error: unknown }>
export interface DistillCompaction {
  compactNow(agent: ManualCompactAgentContext, signal: AbortSignal): Promise<{
    summary: readonly { type: string; text?: string }[]
  } | null>
}
export type ArtifactWriter = (handle: FileHandle, content: string, signal: AbortSignal) => Promise<void>
export type DistillReader = (id: SessionId, signal: AbortSignal) => Promise<DistillSource>
export class DistillError extends Error {
  constructor(readonly stage: string, id: SessionId, reason: unknown) {
    super(`Distill [${stage}] (${id}): ${reason instanceof Error ? reason.message : String(reason)}`, { cause: reason })
  }
}

/** Abort waiting even for a defective injected service; consume late rejection. */
export async function abortable<T>(job: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) { void job.catch(() => {}); signal.throwIfAborted() }
  let listener!: () => void
  const aborted = new Promise<never>((_, reject) => {
    listener = () => reject(signal.reason)
    signal.addEventListener('abort', listener, { once: true })
  })
  try { return await Promise.race([job, aborted]) }
  finally { signal.removeEventListener('abort', listener) }
}
const within = (parent: string, child: string): boolean => {
  const tail = relative(parent, child)
  return !tail || (!tail.startsWith(`..${sep}`) && tail !== '..' && !isAbsolute(tail))
}
/** Re-evaluate the nearest existing parent before any directory creation.
 * A rejected path is only reported; never guess which directories to remove.
 */
async function validateOutputParent(directory: string, protectedHome?: string, requireExisting = false): Promise<void> {
  let parent = directory
  for (;;) {
    try { await lstat(parent); break } catch (error) {
      if (requireExisting || (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      const upper = resolve(parent, '..')
      if (upper === parent) throw error
      parent = upper
    }
  }
  if (await realpath(parent) !== parent || !(await lstat(parent)).isDirectory()) throw new Error('Output parent must be a canonical directory')
  if (protectedHome && (within(protectedHome, directory) || within(protectedHome, parent))) throw new Error('Output must be outside the DSH persistence home')
}

/** Compaction + artifact lifecycle. No marker/Workspace write APIs. */
export class SessionDistiller {
  private readonly stop = new AbortController()
  constructor(private readonly read: DistillReader, private readonly resolveAgent: ResolveAgent,
    private readonly compaction: DistillCompaction, private readonly directory = '', private readonly timeoutMs = 300_000,
    private readonly writeArtifact: ArtifactWriter = (handle, content, signal) => handle.writeFile(content, { encoding: 'utf8', signal })) {}
  dispose(): void { this.stop.abort(new Error('Trash Host is unloading')) }

  async run(id: SessionId): Promise<DistillResult> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(new Error('Distillation timed out')), this.timeoutMs)
    timer.unref()
    const stopping = () => controller.abort(this.stop.signal.reason)
    this.stop.signal.addEventListener('abort', stopping, { once: true })
    if (this.stop.signal.aborted) stopping()
    const signal = controller.signal
    let stage = 'read'
    try {
      signal.throwIfAborted()
      const source = await abortable(this.read(id, signal), signal)
      if (source.id !== id) throw new Error('Reader returned a different session')
      stage = 'path'
      if (!this.directory && (!source.cwd || !isAbsolute(source.cwd))) throw new Error('Session has no absolute cwd; configure an absolute distillDir')
      if (this.directory && !isAbsolute(this.directory)) throw new Error('distillDir must be an absolute path')
      const directory = resolve(this.directory || join(source.cwd!, 'd-trash-distill'))
      await validateOutputParent(directory, source.protectedHome)
      stage = 'resolve'
      const found = await abortable(this.resolveAgent(id), signal)
      signal.throwIfAborted()
      if ('error' in found) throw found.error
      const agent = found.agent
      if (!agent || agent.session?.id !== id || !agent.options || typeof agent.runMaintenance !== 'function') {
        throw new Error('Session controller did not resolve a ManualCompactAgentContext for this session')
      }
      stage = 'compaction'
      // compactNow owns runMaintenance; nesting it would reject the idle task.
      const result = await abortable(this.compaction.compactNow(agent, signal), signal)
      signal.throwIfAborted()
      if (!result) throw new Error('Compaction produced no useful summary')
      const body = result.summary.filter(block => block.type === 'text').map(block => block.text ?? '').join('\n').trim()
      if (!body) throw new Error('Compaction produced no text summary')
      stage = 'write'
      signal.throwIfAborted()
      // Compaction may wait minutes: do not reuse its earlier path check.
      await validateOutputParent(directory, source.protectedHome)
      signal.throwIfAborted()
      await mkdir(directory, { recursive: true, mode: 0o700 })
      await validateOutputParent(directory, source.protectedHome, true)
      const now = new Date().toISOString()
      const shortId = id.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 12) || createHash('sha256').update(id).digest('hex').slice(0, 12)
      const stem = `${now.slice(0, 10)}-${shortId}`
      // An exclusive file keeps earlier results intact, including other Hosts.
      let file = join(directory, `${stem}-distill.md`)
      let handle
      try { handle = await open(file, 'wx', 0o600) }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
        file = join(directory, `${stem}-${randomUUID()}-distill.md`)
        handle = await open(file, 'wx', 0o600)
      }
      try {
        signal.throwIfAborted()
        await this.writeArtifact(handle, `# Session distillation\n\n- Session ID: ${JSON.stringify(id)}\n- Title: ${JSON.stringify(source.title)}\n- Session time: ${new Date(source.createdAt).toISOString()}\n- Generated at: ${now}\n- Mode: compaction\n- Distillation type: session core\n\n${body}\n`, signal)
        signal.throwIfAborted()
        await handle.close()
        signal.throwIfAborted()
      } catch (error) { await handle.close().catch(() => {}); await unlink(file).catch(() => {}); throw error }
      return { path: file, mode: 'compaction', summary: body.slice(0, 240) }
    } catch (error) { throw new DistillError(stage, id, error) }
    finally { clearTimeout(timer); this.stop.signal.removeEventListener('abort', stopping) }
  }
}
