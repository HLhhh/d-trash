import { Service, type Context } from '@deepseek-ai/cordis';
import type { SessionId } from '@deepseek-ai/dsh-session/types';
import { TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol';
import Schema from '@deepseek-ai/schemastery';
import type { DistillDependencies } from '../core/ports.js';
import type { DistillFiles, DistillResult, TrashRecord } from '../core/types.js';
export type { TrashRecord } from '../core/types.js';
declare module '@deepseek-ai/cordis' {
    interface Context {
        trash: TrashService;
    }
}
export interface Config {
    distillDir: string;
}
export declare const Config: Schema<Config>;
export type { DistillDependencies } from '../core/ports.js';
/** Host-only owner of trash markers and their archive/restore operations. */
export default class TrashService extends TypertRemoteService {
    static Config: Schema<Config>;
    static inject: string[];
    private readonly core;
    constructor(ctx: Context, config?: Config, dependencies?: DistillDependencies);
    /** Cordis class-plugin apply hook. Return immediately; never await maintenance. */
    [Service.init](): void;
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
    listDistillFiles(): Promise<DistillFiles>;
    /** Reconcile normal markers; retain purge receipts as retryable diagnostics. */
    listTrash(): Promise<Array<[SessionId, TrashRecord]>>;
}
