import { Service, type Context } from '@deepseek-ai/cordis'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { z } from 'zod'
import Schema from '@deepseek-ai/schemastery'
import type { DistillDependencies, StoredTrashRecord } from '../core/ports.js'
import { TrashCore } from '../core/trash-core.js'
import { sessionReader, sessionServices, llmService, transcriptReader } from './dsh-bridges.js'
import type { DistillFiles, DistillResult, TrashRecord } from '../core/types.js'
import type {} from '@deepseek-ai/dsh-session-persistence'
import { OperationLog } from '../core/operation-log.js'
import { NativeSystemTrash } from './os/system-trash.js'
import { acquireWriteLease } from './os/write-lease.js'
import { isCanonicalPath, retrySharing } from './os/fs-retry.js'
import type { RemovalEmitter } from '../core/ports.js'

export type { TrashRecord } from '../core/types.js'

declare module '@deepseek-ai/cordis' {
  interface Context {
    trash: TrashService
  }
}

const trashDomain = defineDomain({
  name: 'trash',
  version: 1,
  tables: {
    trash: domainTable<SessionId, StoredTrashRecord>(z.object({
      trashedAt: z.number(),
      workspaceId: z.string().optional(),
      titleSnapshot: z.string().optional(),
      deferredAt: z.number().optional(),
      purge: z.union([
        z.object({ source: z.string(), dev: z.string(), ino: z.string(), moving: z.literal(true) }).strict(),
        z.object({ source: z.string(), target: z.string(), dev: z.string(), ino: z.string(),
          logsDeleted: z.boolean(), deleting: z.boolean(), moving: z.literal(true).optional() }).strict(),
      ]).optional(),
    })),
  },
})

export interface Config { distillDir: string }
export const Config: Schema<Config> = Schema.object({
  distillDir: Schema.string().default(''),
})
export type { DistillDependencies } from '../core/ports.js'

/** Host-only owner of trash markers and their archive/restore operations. */
export default class TrashService extends TypertRemoteService {
  static Config = Config
  static inject = ['typert', 'storageDomain', 'workspaceRegistry', 'sessionPersistence']

  private readonly core: TrashCore

  constructor(ctx: Context, config: Config = { distillDir: '' }, dependencies: DistillDependencies = {}) {
    super(ctx, 'trash', { namespace: 'trash' })
    const optionalPersistence = () => this.ctx.get('sessionPersistence')
    const persistence = () => {
      const persistence = optionalPersistence()
      if (!persistence) throw new Error('TrashService requires sessionPersistence')
      return persistence
    }
    const services = sessionServices(ctx)
    this.core = new TrashCore({
      openTable: () => this.ctx.storageDomain.open(trashDomain),
      archives: () => {
        const registry = this.ctx.get('workspaceRegistry')
        if (registry === undefined) throw new Error('TrashService requires workspaceRegistry')
        return registry
      },
      sessions: persistence,
      optionalSessions: optionalPersistence,
      systemTrash: new NativeSystemTrash(),
      writeLease: acquireWriteLease,
      fileSystem: { isCanonicalPath, retrySharing },
      removal: { emit: (event, id) => (this.ctx as unknown as RemovalEmitter).emit(event, id) },
      operationLog: home => new OperationLog(home, line => this.ctx.logger.info(line), isCanonicalPath),
      warn: line => this.ctx.logger.warn(line),
      distill: {
        ...dependencies,
        reader: home => dependencies.reader ?? sessionReader(persistence, id => home.home(id)),
        resolveAgent: dependencies.resolveAgent ?? services.resolveAgent,
        llm: dependencies.llm ?? llmService(ctx),
        transcript: dependencies.transcript ?? transcriptReader(persistence),
      },
    }, config)
    ctx.effect(() => () => this.core.dispose())
  }

  /** Cordis class-plugin apply hook. Return immediately; never await maintenance. */
  [Service.init](): void { this.core.start() }

  /**
   * Observable trash = marker ∩ archived. Native unarchive bypasses our lock;
   * listTrash reconciles markers left by later native writes. Check both sides
   * of put so a native unarchive during this operation is compensated now.
   */
  @Remote('trashSession')
  async trashSession(sessionId: SessionId): Promise<void> {
    return this.core.trashSession(sessionId)
  }

  /** Remove the marker before unarchiving; restore it only if still archived. */
  @Remote('restoreSession')
  async restoreSession(sessionId: SessionId): Promise<void> {
    return this.core.restoreSession(sessionId)
  }

  /** Move to system trash, fenced against all other plugin operations and recovery. */
  @Remote('removeFromTrash')
  async removeFromTrash(sessionId: SessionId): Promise<boolean> {
    return this.core.removeFromTrash(sessionId)
  }

  /** Each item commits independently; failures retain markers and name their stages. */
  @Remote('emptyTrash')
  async emptyTrash(): Promise<number> {
    return this.core.emptyTrash()
  }

  @Remote('distillSession')
  async distillSession(sessionId: SessionId): Promise<DistillResult> {
    return this.core.distillSession(sessionId)
  }

  @Remote('listDistillFiles')
  async listDistillFiles(): Promise<DistillFiles> {
    return this.core.listDistillFiles()
  }

  /** Reconcile normal markers; retain purge receipts as retryable diagnostics. */
  @Remote('listTrash')
  async listTrash(): Promise<Array<[SessionId, TrashRecord]>> {
    return this.core.listTrash()
  }
}
