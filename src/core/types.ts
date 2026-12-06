// Wire interfaces retain field names/mutability; public readonly Error fields are final-style contracts.
// Public text constants retain their exact literal types so generated declarations do not widen.
/** Stable wire marker: Typert preserves error messages, not custom properties. */
export enum TrashErrorCode {
    SessionLockBusy = 'D_TRASH_SESSION_LOCK_BUSY',
    Deferred = 'D_TRASH_DEFERRED'
}
export const SESSION_LOCK_BUSY_PREFIX = `[${TrashErrorCode.SessionLockBusy}] `;
export const DEFERRED_PREFIX = `[${TrashErrorCode.Deferred}] `;

/** Queue acknowledgement travels through the existing Remote error channel. */
export class DeferredError extends Error {
    public readonly code: TrashErrorCode.Deferred = TrashErrorCode.Deferred;
    public constructor(reason: string, cause: unknown) {
        super(`${DEFERRED_PREFIX}${reason}`, { cause });
    }
}
/** Plugin-owned marker; session logs remain owned by DSH. */
export interface TrashRecord {
    /** Host retains a private purge receipt; show diagnosis and allow deletion retry. */
    purgePending?: boolean;
    /** Queued before deletion starts; Restore cancels the queue. */
    deferred?: boolean;
    trashedAt: number;
    workspaceId?: string;
    titleSnapshot?: string;
}
/** Host-owned distillation wire data; never contains source transcript. */
export interface DistillResult {
    path: string;
    summary: string;
    mode: 'session' | 'llm';
    provider?: string;
    model?: string;
    /** null: the source Agent uses its own context; no plugin transcript. */
    transcript: TranscriptStats | null;
}

export interface TranscriptChunkStats {
    startMessage: number;
    endMessage: number;
    inputChars: number;
    truncated: boolean;
}

export interface TranscriptStats {
    originalMessages: number;
    textMessages: number;
    retainedMessages: number;
    omittedOldest: number;
    truncatedMessages: number;
    truncated: boolean;
    inputChars: number;
    /** Absent only on artifacts generated before chunked summarization. */
    chunkCount?: number;
    chunks?: TranscriptChunkStats[];
}
/** Disk-backed metadata only. No Markdown body or transcript in this list. */
export interface DistillFile {
    path: string;
    name: string;
    generatedAt: string;
    sessionId: string;
    mode: DistillResult['mode'];
    transcript: TranscriptStats | null;
}

export interface DistillFiles {
    files: DistillFile[];
    warnings: string[];
}
