import type { DistillResult } from '../../core/types.js'

export interface DistillTask {
  sessionId: string
  state: 'distilling' | 'moving' | 'failed' | 'completed'
  direct: boolean
  result?: DistillResult
  error?: string
}
const message = (error: unknown) => error && typeof error === 'object' && 'message' in error ? String(error.message) : String(error)

/** Shared by all slots; row/panel unmount never cancels an accepted task. */
export class DistillTasks {
  private tasks = new Map<string, DistillTask>()
  private listeners = new Set<() => void>()
  private stopped = false
  constructor(private readonly distill: (id: string) => Promise<DistillResult>,
    private readonly move: (id: string) => Promise<void>, private readonly saved: () => void) {}
  snapshot = (): readonly DistillTask[] => [...this.tasks.values()]
  subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => this.listeners.delete(listener) }
  running(id: string): boolean { const state = this.tasks.get(id)?.state; return state === 'distilling' || state === 'moving' }
  private publish(task: DistillTask): void {
    this.tasks.set(task.sessionId, task)
    for (const listener of this.listeners) listener()
  }
  start(id: string, direct = false): boolean {
    if (this.stopped || this.running(id)) return false
    // Retain a successful file when only the subsequent trash write needs retry.
    const previous = this.tasks.get(id)
    const result = previous?.state === 'failed' ? previous.result : undefined
    direct ||= previous?.state === 'failed' && previous.direct
    this.publish({ sessionId: id, state: direct || result ? 'moving' : 'distilling', result, direct })
    void this.execute(id, result, direct)
    return true
  }
  private async execute(id: string, result: DistillResult | undefined, direct: boolean): Promise<void> {
    try {
      if (!direct && !result) {
        result = await this.distill(id)
        if (this.stopped) return
        this.saved()
      }
      if (this.stopped) return
      this.publish({ sessionId: id, state: 'moving', result, direct })
      await this.move(id)
      if (!this.stopped) this.publish({ sessionId: id, state: 'completed', result, direct })
    } catch (error) {
      if (!this.stopped) this.publish({ sessionId: id, state: 'failed', result, direct, error: message(error) })
    }
  }
  dispose(): void { this.stopped = true; this.listeners.clear() }
}
