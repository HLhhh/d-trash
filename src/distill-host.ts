import type { Context } from '@deepseek-ai/cordis'
import type { SessionPersistence } from '@deepseek-ai/dsh-session-persistence'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { DistillCompaction, DistillReader, ResolveAgent } from './distill.js'

/** Optional public services, verified in installed DSH rc.5 source.
 * Resolve lookups per invocation so ordinary trash works without compaction.
 */
interface RuntimeLookup {
  get(name: 'sessionController'): { resolveAgent: ResolveAgent } | undefined
  get(name: 'compaction'): DistillCompaction | undefined
}
export function compactionServices(ctx: Context): { resolveAgent: ResolveAgent; compaction: DistillCompaction } {
  const runtime = ctx as unknown as RuntimeLookup
  return {
    resolveAgent: id => {
      const controller = runtime.get('sessionController')
      if (!controller) throw new Error('DSH sessionController is unavailable')
      return controller.resolveAgent(id)
    },
    compaction: { compactNow(agent, signal) {
      const engine = runtime.get('compaction')
      if (!engine) throw new Error('DSH context compaction is unavailable')
      return engine.compactNow(agent, signal)
    } },
  }
}

/** Read metadata only. Never derive/serialize a transcript or append events. */
export function sessionReader(persistence: () => SessionPersistence, home: (id: SessionId) => Promise<string>): DistillReader {
  return async (id, signal) => {
    const handle = await persistence().open(id, 'read', { signal })
    try {
      const { events } = await handle.read(undefined, undefined, { signal })
      signal.throwIfAborted()
      const title = [...events as readonly { type: string; data: unknown }[]].reverse().find(event => event.type === 'session/title')?.data
      return { id, title: title && typeof title === 'object' && 'title' in title && typeof title.title === 'string' ? title.title : id,
        createdAt: handle.header.createdAt, cwd: handle.header.cwd, protectedHome: await home(id) }
    } finally { await handle.close() }
  }
}
