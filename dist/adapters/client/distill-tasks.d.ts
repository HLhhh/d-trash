import type { DistillResult } from '../../core/types.js';
export interface DistillTask {
    sessionId: string;
    state: 'distilling' | 'moving' | 'failed' | 'completed';
    direct: boolean;
    result?: DistillResult;
    distillError?: string;
    error?: string;
}
/** Shared by all slots; row/panel unmount never cancels an accepted task. */
export declare class DistillTasks {
    private readonly distill;
    private readonly move;
    private readonly saved;
    private tasks;
    private listeners;
    private stopped;
    constructor(distill: (id: string) => Promise<DistillResult>, move: (id: string) => Promise<void>, saved: () => void);
    snapshot: () => readonly DistillTask[];
    subscribe: (listener: () => void) => (() => void);
    running(id: string): boolean;
    private publish;
    start(id: string, direct?: boolean): boolean;
    private execute;
    dispose(): void;
}
