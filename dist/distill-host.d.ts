import type { Context } from '@deepseek-ai/cordis';
import type { SessionPersistence } from '@deepseek-ai/dsh-session-persistence';
import type { SessionId } from '@deepseek-ai/dsh-session/types';
import { type DistillCompaction, type DistillReader, type DistillLlm, type ResolveAgent } from './distill.js';
import { type TranscriptReader } from './distill-transcript.js';
/** Structural subset of installed rc.5 GenerateOptions / StreamChunk. */
export interface LlmStreamService {
    stream(options: {
        provider: string;
        model: string;
        reasoningEffort?: string;
        system: string;
        messages: {
            role: 'user';
            content: {
                type: 'text';
                text: string;
            }[];
        }[];
        tools: [];
        signal: AbortSignal;
        maxTokens: number;
    }): AsyncIterable<{
        type: string;
        index?: number;
        text?: string;
        blockType?: string;
        block?: {
            type: string;
            text?: string;
        };
        reason?: {
            kind: string;
            failure?: {
                message: string;
            };
        };
    }>;
}
export declare function compactionServices(ctx: Context): {
    resolveAgent: ResolveAgent;
    compaction: DistillCompaction;
};
/** One auxiliary call, without an Agent, session id, tool executor, or source write. */
export declare function llmService(ctx: Context): DistillLlm;
/** Detached derived surface, not the live SessionStore; only used for fallback. */
export declare function transcriptReader(persistence: () => SessionPersistence): TranscriptReader;
/** Read metadata only. Never derive/serialize a transcript or append events. */
export declare function sessionReader(persistence: () => SessionPersistence, home: (id: SessionId) => Promise<string>): DistillReader;
