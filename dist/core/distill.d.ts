import { type FileHandle } from 'node:fs/promises';
import type { SessionId } from '@deepseek-ai/dsh-session/types';
import type { DistillResult } from './types.js';
import { type TranscriptReader } from './distill-transcript.js';
export interface DistillSource {
    id: SessionId;
    title: string;
    createdAt: number;
    cwd?: string;
    /** Validated persistence home; artifacts must stay outside it. */
    protectedHome?: string;
}
export type { ResolveAgent } from './distill-turn.js';
import { type ResolveAgent } from './distill-turn.js';
export interface DistillLlm {
    summarize(text: string, signal: AbortSignal, phase?: 'chunk' | 'merge'): Promise<{
        body: string;
        provider: string;
        model: string;
    }>;
}
export type ArtifactWriter = (handle: FileHandle, content: string, signal: AbortSignal) => Promise<void>;
export type DistillReader = (id: SessionId, signal: AbortSignal) => Promise<DistillSource>;
export declare class DistillError extends Error {
    readonly stage: string;
    readonly mode?: DistillResult["mode"] | undefined;
    constructor(stage: string, id: SessionId, reason: unknown, mode?: DistillResult["mode"] | undefined);
}
/** Keep diagnostic messages/causes; discard body-bearing fields and echoed payloads. */
export declare function distillFailureReason(error: unknown): string;
/** Abort waiting even for a defective injected service; consume late rejection. */
export declare function abortable<T>(job: Promise<T>, signal: AbortSignal): Promise<T>;
/** Re-evaluate the nearest existing parent before any directory creation.
 * A rejected path is only reported; never guess which directories to remove.
 */
export declare function validateOutputParent(directory: string, protectedHome?: string, isExistingRequired?: boolean): Promise<void>;
/** Initial selection only; every candidate keeps the same canonical/home gates. */
export declare function selectDistillDirectory(source: DistillSource, configured?: string): Promise<string>;
/** In-session question + artifact lifecycle. No marker/Workspace write APIs. */
export declare class SessionDistiller {
    private readonly read;
    private readonly resolveAgent;
    private readonly directory;
    private readonly timeoutMs;
    private readonly writeArtifact;
    private readonly llm?;
    private readonly readTranscript?;
    private readonly stop;
    constructor(read: DistillReader, resolveAgent: ResolveAgent, directory?: string, timeoutMs?: number, writeArtifact?: ArtifactWriter, llm?: DistillLlm | undefined, readTranscript?: TranscriptReader | undefined);
    private readFallbackTranscript;
    private getLlm;
    dispose(): void;
    run(id: SessionId): Promise<DistillResult>;
}
