import { type FileHandle } from 'node:fs/promises';
import type { SessionId } from '@deepseek-ai/dsh-session/types';
import type { DistillResult } from './types.js';
export interface DistillSource {
    id: SessionId;
    title: string;
    createdAt: number;
    cwd?: string;
    /** Validated persistence home; artifacts must stay outside it. */
    protectedHome?: string;
}
/** Structural bridge to rc.5 ManualCompactAgentContext; no task agent/prompt. */
export interface ManualCompactAgentContext {
    session: {
        id: SessionId;
    };
    options: {
        provider?: string;
        model?: string;
    };
    runMaintenance<T>(task: (signal: AbortSignal) => Promise<T>): Promise<T>;
}
export type ResolveAgent = (id: SessionId) => Promise<{
    agent: ManualCompactAgentContext;
} | {
    error: unknown;
}>;
export interface DistillCompaction {
    compactNow(agent: ManualCompactAgentContext, signal: AbortSignal): Promise<{
        summary: readonly {
            type: string;
            text?: string;
        }[];
    } | null>;
}
export type ArtifactWriter = (handle: FileHandle, content: string, signal: AbortSignal) => Promise<void>;
export type DistillReader = (id: SessionId, signal: AbortSignal) => Promise<DistillSource>;
export declare class DistillError extends Error {
    readonly stage: string;
    constructor(stage: string, id: SessionId, reason: unknown);
}
/** Abort waiting even for a defective injected service; consume late rejection. */
export declare function abortable<T>(job: Promise<T>, signal: AbortSignal): Promise<T>;
/** Compaction + artifact lifecycle. No marker/Workspace write APIs. */
export declare class SessionDistiller {
    private readonly read;
    private readonly resolveAgent;
    private readonly compaction;
    private readonly directory;
    private readonly timeoutMs;
    private readonly writeArtifact;
    private readonly stop;
    constructor(read: DistillReader, resolveAgent: ResolveAgent, compaction: DistillCompaction, directory?: string, timeoutMs?: number, writeArtifact?: ArtifactWriter);
    dispose(): void;
    run(id: SessionId): Promise<DistillResult>;
}
