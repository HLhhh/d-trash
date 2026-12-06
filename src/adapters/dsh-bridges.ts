import type { Context } from '@deepseek-ai/cordis'
import type { SessionPersistence } from '@deepseek-ai/dsh-session-persistence'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { Session } from '@deepseek-ai/dsh-session'
import { abortable, type DistillReader, type DistillLlm, type ResolveAgent } from '../core/distill.js'
import { DISTILL_PROMPT, CHUNK_PROMPT, MERGE_PROMPT, CHUNK_MAX_TOKENS, SUMMARY_MAX_TOKENS, CHUNK_MAX_OUTPUT_CHARS, SUMMARY_MAX_OUTPUT_CHARS, isDistillRequest, type TranscriptReader } from '../core/distill-transcript.js'

/** Structural subset of installed rc.5 GenerateOptions / StreamChunk. */
export interface LlmStreamService {
  stream(options: { provider: string; model: string; reasoningEffort?: string; system: string;
    messages: { role: 'user'; content: { type: 'text'; text: string }[] }[]; tools: []; signal: AbortSignal; maxTokens: number }): AsyncIterable<{
      type: string; index?: number; text?: string; blockType?: string; block?: { type: string; text?: string };
      reason?: { kind: string; failure?: { message: string } }
    }>
}

/** Optional public services, verified in installed DSH rc.5 source.
 * Resolve lookups per invocation so ordinary trash works without a session controller.
 */
interface RuntimeLookup {
  get(name: 'sessionController'): { resolveAgent: ResolveAgent } | undefined
  get(name: 'llm'): LlmStreamService | undefined
  get(name: 'agentDefaultModel'): { currentSelection(): { provider: string; model: string; reasoningEffort?: string } } | undefined
}
export function sessionServices(ctx: Context): { resolveAgent: ResolveAgent } {
  const runtime = ctx as unknown as RuntimeLookup
  return { resolveAgent: id => {
    const controller = runtime.get('sessionController')
    if (!controller) throw new Error('DSH sessionController is unavailable')
    return controller.resolveAgent(id)
  } }
}

/** Bounded auxiliary calls, without an Agent, session id, tool executor, or source write. */
export function llmService(ctx: Context): DistillLlm {
  const runtime = ctx as unknown as RuntimeLookup
  return { async summarize(text, signal, phase) {
    const llm = runtime.get('llm')
    if (!llm) throw new Error('DSH llm is unavailable')
    const selection = runtime.get('agentDefaultModel')?.currentSelection()
    if (!selection?.provider?.trim() || !selection.model?.trim()) throw new Error('DSH default model selection is unavailable')
    const stream = llm.stream({ provider: selection.provider, model: selection.model,
      ...(selection.reasoningEffort ? { reasoningEffort: selection.reasoningEffort } : {}),
      system: phase === 'chunk' ? CHUNK_PROMPT : phase === 'merge' ? MERGE_PROMPT : DISTILL_PROMPT, messages: [{ role: 'user', content: [{ type: 'text', text }] }], tools: [], signal, maxTokens: phase === 'chunk' ? CHUNK_MAX_TOKENS : SUMMARY_MAX_TOKENS })
    const iterator = stream[Symbol.asyncIterator]()
    const blocks = new Map<number, string>()
    let finished = false
    try {
      for (;;) {
        const next = await abortable(iterator.next(), signal)
        signal.throwIfAborted()
        if (next.done) break
        if (finished) throw new Error('LLM emitted data after finish')
        const chunk = next.value
        if (chunk.type === 'tool-call-delta' || chunk.blockType === 'tool-call' || chunk.block?.type === 'tool-call') throw new Error('LLM attempted a forbidden tool call')
        if (chunk.type === 'text-delta') blocks.set(chunk.index!, (blocks.get(chunk.index!) ?? '') + (chunk.text ?? ''))
        if (chunk.type === 'block-end' && chunk.block?.type === 'text') blocks.set(chunk.index!, chunk.block.text ?? '')
        if ([...blocks.values()].join('\n').length > (phase === 'chunk' ? CHUNK_MAX_OUTPUT_CHARS : SUMMARY_MAX_OUTPUT_CHARS)) throw new Error('LLM summary exceeds output limit')
        if (chunk.type === 'finish') {
          if (chunk.reason?.kind !== 'stop') throw new Error(`LLM did not complete: ${chunk.reason?.kind ?? 'unknown'}${chunk.reason?.failure?.message ? ` (${chunk.reason.failure.message})` : ''}`)
          finished = true
        }
      }
      if (!finished) throw new Error('LLM stream ended without a successful finish')
      return { body: [...blocks].sort(([a], [b]) => a - b).map(([, value]) => value).join('\n'), provider: selection.provider, model: selection.model }
    } finally {
      // Never block timeout/unload on a defective iterator's pending next/return.
      try { void Promise.resolve(iterator.return?.()).catch(() => {}) } catch { /* cleanup best effort */ }
    }
  } }
}

/** Detached derived surface, not the live SessionStore; only used for fallback. */
export function transcriptReader(persistence: () => SessionPersistence): TranscriptReader {
  return async (id, signal, exclusions) => {
    const handle = await persistence().open(id, 'read', { signal })
    try {
      const { events } = await handle.read(undefined, undefined, { signal })
      signal.throwIfAborted()
      // A prefix preserves surface-operation references and excludes the entire
      // attempted turn, foreign input and any late answer, even after storage flush.
      const beforeSeq = exclusions?.beforeSeq
      const prefix = beforeSeq === undefined ? events : events.filter(event => event.seq < beforeSeq)
      if (prefix.length < (handle.inheritedEventCount ?? 0)) throw new Error('Transcript boundary precedes inherited events')
      const session = Session.create(id, prefix, handle.header, handle.inheritedEventCount)
      const tainted = new Set<number>(), excluded = new Set<string>()
      let turn: number | undefined
      for (const event of prefix) {
        if (event.type === 'turn/start') turn = event.data.turn
        if (event.type === 'user/message' && isDistillRequest(event.data, exclusions?.requestId)) {
          excluded.add(event.data.id)
          if (turn !== undefined) tainted.add(turn)
        }
        if (event.type === 'turn/end') turn = undefined
      }
      // Remove historical distillation turns as well, using durable turn/id
      // evidence; do not guess which ordinary user text belongs to a question.
      turn = undefined
      for (const event of prefix) {
        if (event.type === 'turn/start') turn = event.data.turn
        if (event.type === 'user/message' && turn !== undefined && tainted.has(turn)) excluded.add(event.data.id)
        if (event.type === 'assistant/message' && tainted.has(event.data.turn)) excluded.add(event.data.message.id)
        if (event.type === 'turn/end') turn = undefined
      }
      return session.deriveMessages().map(message => excluded.has(message.id) ? { ...message, content: [] } : message)
    } finally { await handle.close() }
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
