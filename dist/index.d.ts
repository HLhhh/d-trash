import { Service, type Context } from '@deepseek-ai/cordis';
import type { SessionId } from '@deepseek-ai/dsh-session/types';
import { TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol';
import Schema from '@deepseek-ai/schemastery';
import { type DistillReader, type DistillLlm, type ResolveAgent, type ArtifactWriter } from './distill.js';
import type { TranscriptReader } from './distill-transcript.js';
import type { DistillFiles, DistillResult } from './types.js';
import { type TrashRecord } from './types.js';
export type { TrashRecord } from './types.js';
declare module '@deepseek-ai/cordis' {
    interface Context {
        trash: TrashService;
    }
}
export interface Config {
    distillDir: string;
}
export declare const Config: Schema<Config>;
export interface DistillDependencies {
    reader?: DistillReader;
    resolveAgent?: ResolveAgent;
    llm?: DistillLlm;
    transcript?: TranscriptReader;
    timeoutMs?: number;
    writeArtifact?: ArtifactWriter;
}
/** Host-only owner of trash markers and their archive/restore operations. */
export default class TrashService extends TypertRemoteService {
    static Config: Schema<Config>;
    static inject: string[];
    private readonly distillFiles;
    private readonly distilling;
    private readonly distiller;
    private readonly purger;
    private readonly operationLog;
    private readonly action;
    private domainPromise?;
    private persistenceHome?;
    private readonly sessions;
    private readonly writes;
    private boundary;
    private stopped;
    private startupTimer?;
    private startupStarted;
    private readonly startupSettled;
    constructor(ctx: Context, config?: Config, dependencies?: DistillDependencies);
    /** Cordis class-plugin apply hook. Return immediately; never await maintenance. */
    [Service.init](): void;
    private scheduleStartup;
    private retryDeferred;
    /**
     * Observable trash = marker ∩ archived. Native unarchive bypasses our lock;
     * listTrash reconciles markers left by later native writes. Check both sides
     * of put so a native unarchive during this operation is compensated now.
     */
    trashSession(sessionId: SessionId): Promise<void>;
    /** Remove the marker before unarchiving; restore it only if still archived. */
    restoreSession(sessionId: SessionId): Promise<void>;
    /** Move to system trash, fenced against all other plugin operations and recovery. */
    removeFromTrash(sessionId: SessionId): Promise<boolean>;
    /** Each item commits independently; failures retain markers and name their stages. */
    emptyTrash(): Promise<number>;
    distillSession(sessionId: SessionId): Promise<DistillResult>;
    private warnDistillCatalog;
    listDistillFiles(): Promise<DistillFiles>;
    private report;
    private operation;
    /** Use already-open receipts after rename, otherwise obtain an actual stat.
     * list supplies candidate ids only; it never authorizes a guessed log path.
     */
    private logHome;
    /** Any purge/empty first resumes durable intents, including move-before-crash.
     * deleteStaged validates the sibling staging path for every receipt; invalid
     * (including legacy in-root) targets keep their marker for diagnosis.
     */
    private recoverStaging;
    private purgeSession;
    /** Both system-trash and absent-log cleanup reach here only after marker commit.
     * This is a notification, not a registry mutation or a deletion receipt.
     */
    private notifyRemoved;
    /** Reconcile normal markers; retain purge receipts as retryable diagnostics. */
    listTrash(): Promise<Array<[SessionId, TrashRecord]>>;
    private domain;
    /** Register synchronously so later calls cannot overtake an awaiting job. */
    private forSession;
    /** Fence earlier writes; generation waits remain outside the mutation boundary. */
    private exclusive;
    private compensate;
    private workspaceRegistry;
}
