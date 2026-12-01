import type { Context } from '@deepseek-ai/cordis';
import type { SessionPersistence } from '@deepseek-ai/dsh-session-persistence';
import type { SessionId } from '@deepseek-ai/dsh-session/types';
import type { DistillCompaction, DistillReader, ResolveAgent } from './distill.js';
export declare function compactionServices(ctx: Context): {
    resolveAgent: ResolveAgent;
    compaction: DistillCompaction;
};
/** Read metadata only. Never derive/serialize a transcript or append events. */
export declare function sessionReader(persistence: () => SessionPersistence, home: (id: SessionId) => Promise<string>): DistillReader;
