/** STYLE.md exceptions: readonly interface observations are Java-final-style contracts;
 * type guards and generic constraints retain TypeScript narrowing/port typing;
 * Promise/async-await preserve Host I/O and scheduling. Interface signatures stay unchanged.
 */
import type { BigIntStats } from 'node:fs';
import type { SessionId } from '@deepseek-ai/dsh-session/types';
import type { TrashRecord } from './types.js';
import type { PurgeIntent } from './purge.js';
import type { TrashAction } from './operation-log.js';
import type { DistillReader, DistillLlm, ResolveAgent, ArtifactWriter } from './distill.js';
import type { TranscriptReader } from './distill-transcript.js';
export interface StoredTrashRecord extends TrashRecord {
    purge?: PurgeIntent;
    deferredAt?: number;
}

export interface TrashTable {
    get(id: SessionId): StoredTrashRecord | undefined;
    put(id: SessionId, record: StoredTrashRecord): Promise<void>;
    delete(id: SessionId): Promise<boolean>;
    deleteMany(ids: readonly SessionId[]): Promise<number>;
    entries(): IterableIterator<[
        SessionId,
        StoredTrashRecord
    ]>;
    keys(): IterableIterator<SessionId>;
}
/** One lazy-open marker store; the Host adapts its domain handle structurally. */
export interface TrashStore {
    table(name: 'trash'): TrashTable;
    close(): Promise<void>;
}

export interface ArchiveRegistry {
    readonly archivedSessionIds: readonly SessionId[];
    archiveSession(id: SessionId, options: {
        stopActivity: boolean;
    }): Promise<void>;
    unarchiveSession(id: SessionId): Promise<void>;
    list(): readonly {
        readonly sessionIds: readonly SessionId[];
        detachSession(id: SessionId): Promise<void>;
    }[];
}
/** Only the observation fields used by trash; no persistence-service ownership. */
export interface SessionSnapshot {
    readonly header: {
        readonly id: SessionId;
        readonly cwd?: string;
    };
    readonly location?: {
        readonly kind: string;
        readonly path: string;
    };
}

export interface SessionLocator {
    stat(id: SessionId): Promise<SessionSnapshot | undefined>;
    list(): Promise<readonly SessionSnapshot[]>;
}
/** Move on the same volume; never copy or erase. Recheck before mutation. */
export interface SystemTrash {
    move(source: string, identity: BigIntStats, recheck: () => Promise<void>): Promise<void>;
}

export interface WriteLease {
    verify(): Promise<void>;
    release(): Promise<void>;
}

export type AcquireWriteLease = (directory: string, allowMissing?: boolean) => Promise<WriteLease>;
export interface RemovalEmitter {
    emit(event: 'api-session/removed', sessionId: SessionId): void;
}

export type HomeResolver = (id?: SessionId) => Promise<string>;
export interface SessionHomeResolver {
    home(id: SessionId): Promise<string>;
    homeFromSource(source: string): Promise<string>;
}

export interface OperationLogSink {
    prepare(id?: SessionId): Promise<void>;
    write(action: TrashAction, id: SessionId | null, stage: string, result: string, reason?: unknown): Promise<void>;
}
/** OS path/retry policy shared by purge and operation-log I/O. */
export interface FileSystemPolicy {
    isCanonicalPath(path: string): Promise<boolean>;
    retrySharing<T>(operation: () => Promise<T>, platform?: NodeJS.Platform): Promise<T>;
}

export interface DistillDependencies {
    reader?: DistillReader;
    resolveAgent?: ResolveAgent;
    llm?: DistillLlm;
    transcript?: TranscriptReader;
    timeoutMs?: number;
    writeArtifact?: ArtifactWriter;
}

export interface DistillPorts extends Omit<DistillDependencies, 'reader' | 'resolveAgent'> {
    reader(home: SessionHomeResolver): DistillReader;
    resolveAgent: ResolveAgent;
}

export interface TrashPorts {
    openTable(): Promise<TrashStore>;
    archives(): ArchiveRegistry;
    sessions(): SessionLocator;
    optionalSessions(): SessionLocator | undefined;
    systemTrash: SystemTrash;
    writeLease: AcquireWriteLease;
    fileSystem: FileSystemPolicy;
    removal: RemovalEmitter;
    operationLog(home: HomeResolver): OperationLogSink;
    warn(line: string): void;
    distill: DistillPorts;
}
