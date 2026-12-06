import type { SessionId } from '@deepseek-ai/dsh-session/types';
import type { TranscriptStats, TranscriptChunkStats } from './types.js';
export interface TranscriptMessage {
    id?: string;
    role: string;
    source?: {
        kind?: string;
    };
    content: readonly {
        type: string;
        text?: string;
    }[];
}
export interface TranscriptExclusions {
    /** Reconstruct only the prefix before our attempted turn, including on late reads. */
    beforeSeq?: number;
    requestId?: string;
}
export type TranscriptReader = (id: SessionId, signal: AbortSignal, exclusions?: TranscriptExclusions) => Promise<readonly TranscriptMessage[]>;
export declare function isDistillRequest(message: TranscriptMessage, requestId?: string): boolean;
export declare const CHUNK_OUTPUT_CHAR_BUDGET: number;
export declare const SUMMARY_OUTPUT_CHAR_BUDGET: number;
export declare const CHUNK_MAX_TOKENS: number;
export declare const SUMMARY_MAX_TOKENS: number;
export declare const CHUNK_MAX_OUTPUT_CHARS: number;
export declare const SUMMARY_MAX_OUTPUT_CHARS: number;
export declare const DISTILL_PROMPT: string;
export declare const CHUNK_PROMPT: string;
export declare const MERGE_PROMPT: string;
export interface TranscriptChunk {
    text: string;
    stats: TranscriptChunkStats;
}
export interface CompressedTranscript {
    text: string;
    stats: TranscriptStats;
    chunks: TranscriptChunk[];
}
/** UTF-16 bounds include framing; complete message rows keep original evidence numbers. */
export declare function compressTranscript(messages: readonly TranscriptMessage[], exclusions?: TranscriptExclusions): CompressedTranscript;
