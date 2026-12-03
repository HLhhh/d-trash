const message = (error) => error && typeof error === 'object' && 'message' in error ? String(error.message) : String(error);
/** Shared by all slots; row/panel unmount never cancels an accepted task. */
export class DistillTasks {
    distill;
    move;
    saved;
    tasks = new Map();
    listeners = new Set();
    stopped = false;
    constructor(distill, move, saved) {
        this.distill = distill;
        this.move = move;
        this.saved = saved;
    }
    snapshot = () => [...this.tasks.values()];
    subscribe = (listener) => { this.listeners.add(listener); return () => this.listeners.delete(listener); };
    running(id) { const state = this.tasks.get(id)?.state; return state === 'distilling' || state === 'moving'; }
    publish(task) {
        this.tasks.set(task.sessionId, task);
        for (const listener of this.listeners)
            listener();
    }
    start(id, direct = false) {
        if (this.stopped || this.running(id))
            return false;
        // Retain a successful file when only the subsequent trash write needs retry.
        const previous = this.tasks.get(id);
        const result = previous?.state === 'failed' ? previous.result : undefined;
        direct ||= previous?.state === 'failed' && previous.direct;
        this.publish({ sessionId: id, state: direct || result ? 'moving' : 'distilling', result, direct });
        void this.execute(id, result, direct);
        return true;
    }
    async execute(id, result, direct) {
        try {
            if (!direct && !result) {
                result = await this.distill(id);
                if (this.stopped)
                    return;
                this.saved();
            }
            if (this.stopped)
                return;
            this.publish({ sessionId: id, state: 'moving', result, direct });
            await this.move(id);
            if (!this.stopped)
                this.publish({ sessionId: id, state: 'completed', result, direct });
        }
        catch (error) {
            if (!this.stopped)
                this.publish({ sessionId: id, state: 'failed', result, direct, error: message(error) });
        }
    }
    dispose() { this.stopped = true; this.listeners.clear(); }
}
