// STYLE.md exception: Promise/async-await and generic types retain the existing asynchronous contracts.
import { constants, type BigIntStats } from 'node:fs';
import { lstat, mkdir, open, rename, rmdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import type { HomeResolver, OperationLogSink } from './ports.js';
import type { SessionId } from '@deepseek-ai/dsh-session/types';
export type TrashAction = 'trashSession' | 'restoreSession' | 'removeFromTrash' | 'emptyTrash' | 'startup' | 'recovery' | 'log-rotate' | 'distill';
export interface OperationRecord {
    ts: string;
    action: TrashAction;
    sessionId: SessionId | null;
    stage: string;
    result: string;
    reason: string | null;
}
// Fixed policy, independent of the Host environment. KEEP counts archives,
// in addition to the active file. A whole record may overshoot MAX_BYTES.
export const MAX_BYTES: number = 4 * 1024 * 1024;
export const KEEP: 3 = 3;
// Share queues across service instances in this process. O_APPEND prevents
// overwrite; rotation never truncates a file, including an already-open inode.
const WRITERS: Map<string, Promise<void>> = new Map<string, Promise<void>>();
function describe(reason: unknown): string {
    try {
        return String(reason);
    }
    catch {
        return 'Unprintable operation error';
    }
}

async function regular(file: string, isCanonicalPath: (path: string) => Promise<boolean>): Promise<BigIntStats | undefined> {
    const info: import("fs").BigIntStats | undefined = await lstat(file, { bigint: true }).catch((error: unknown): undefined => {
        if (getErrorCode(error) === 'ENOENT') {
            return undefined;
        }
        throw error;
    });
    if (info && (!info.isFile() || !await isCanonicalPath(file))) {
        throw new Error(`Operation log must be a canonical regular file: ${file}`);
    }
    return info;
}

function rotationRecord(stage: string, result: string, reason: string): OperationRecord {
    return { ts: new Date().toISOString(), action: 'log-rotate', sessionId: null, stage, result, reason };
}
/** Best effort only: neither discovery, I/O, nor the fallback logger may throw. */
export class OperationLog implements OperationLogSink {
    private home?: string;
    public constructor(private readonly locateHome: HomeResolver, private readonly fallback: (line: string) => void, private readonly isCanonicalPath: (path: string) => Promise<boolean>) { }
    /** Capture stat's home before a purge can rename/remove its source. */
    public async prepare(id?: SessionId): Promise<void> {
        try {
            if (this.home === null || this.home === undefined) {
                this.home = await this.locateHome(id);
            }
        }
        catch { /* write retries and reports the failure */ }
    }

    private degrade(record: OperationRecord, error: unknown): void {
        try {
            this.fallback(JSON.stringify({ ...record, logError: describe(error) }));
        }
        catch { /* best effort */ }
    }

    private async append(file: string, record: OperationRecord): Promise<void> {
        const line: Buffer<ArrayBuffer> = Buffer.from(JSON.stringify(record) + '\n', 'utf8');
        // Other processes can rename/create the active path between lstat/open.
        // Retry only before writing, so a successful append is never duplicated.
        for (let attempt: number = 0;; attempt++) {
            try {
                const before: import("fs").BigIntStats | undefined = await regular(file, this.isCanonicalPath);
                let posixFlags: number = 0;
                if (process.platform !== 'win32') {
                    posixFlags = constants.O_NOFOLLOW | constants.O_NONBLOCK;
                }
                let exclusiveFlags: number = constants.O_EXCL;
                if (before) {
                    exclusiveFlags = 0;
                }
                const handle: import("node:fs/promises").FileHandle = await open(file, constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND
                    | exclusiveFlags | posixFlags, 0o600);
                try {
                    const held: import("fs").BigIntStats = await handle.stat({ bigint: true });
                    const current: import("fs").BigIntStats | undefined = await regular(file, this.isCanonicalPath);
                    if (!held.isFile() || !current || held.ino !== current.ino || held.dev !== current.dev) {
                        const error: OperationLogIdentityError = new OperationLogIdentityError();
                        throw error;
                    }
                    await handle.chmod(0o600);
                    // One write per JSONL record: do not split large records into the
                    // appendFile helper's chunks, which other processes could interleave.
                    const { bytesWritten } = await handle.write(line);
                    if (bytesWritten !== line.length) {
                        throw new Error('Incomplete operation log write');
                    }
                }
                finally {
                    await handle.close();
                }
                return;
            }
            catch (error: unknown) {
                if (attempt >= 24 || !isRetryableLogError(error)) {
                    throw error;
                }
                await setTimeout(20);
            }
        }
    }

    private async rotate(file: string): Promise<void> {
        const before: import("fs").BigIntStats | undefined = await regular(file, this.isCanonicalPath);
        if (!before || before.size <= BigInt(MAX_BYTES)) {
            return;
        }
        // Only rotation needs this cooperative cross-process guard. Appends may
        // still finish through old handles after rename, so this is NOT a
        // cross-process append/rotation transaction. Never steal a stale guard.
        const guard: string = `${file}.rotate`;
        let isAcquired: boolean = false;
        let stage: string = 'guard';
        try {
            for (let attempt: number = 0;; attempt++) {
                try {
                    await mkdir(guard, { mode: 0o700 });
                    isAcquired = true;
                    break;
                }
                catch (error: unknown) {
                    if (getErrorCode(error) !== 'EEXIST' || attempt >= 24) {
                        throw error;
                    }
                    await setTimeout(20);
                }
            }
            // A competing rotator may already have replaced the oversized file.
            const current: import("fs").BigIntStats | undefined = await regular(file, this.isCanonicalPath);
            if (!current || current.size <= BigInt(MAX_BYTES)) {
                return;
            }
            // Validate ALL archive paths before deleting or renaming anything.
            stage = 'validate';
            for (let i: number = 1; i <= KEEP; i++) {
                await regular(`${file}.${i}`, this.isCanonicalPath);
            }
            stage = `delete:${KEEP}`;
            const oldest: import("fs").BigIntStats | undefined = await regular(`${file}.${KEEP}`, this.isCanonicalPath);
            if (oldest) {
                await unlink(`${file}.${KEEP}`);
            }
            for (let i: number = KEEP - 1; i >= 0; i--) {
                let source: string = file;
                if (i !== 0) {
                    source = `${file}.${i}`;
                }
                stage = `rename:${i}->${i + 1}`;
                if (await regular(source, this.isCanonicalPath)) {
                    await rename(source, `${file}.${i + 1}`);
                }
            }
            stage = 'create:0';
            await this.append(file, rotationRecord('complete', 'ok', `trash.log -> trash.log.1; archives=1..${KEEP}; evicted=${getEvictedArchive(oldest)}; MAX_BYTES=${MAX_BYTES}`));
        }
        catch (error: unknown) {
            this.degrade(rotationRecord(stage, 'failed', `archives=1..${KEEP}; ${describe(error)}`), error);
            throw error;
        }
        finally {
            if (isAcquired) {
                try {
                    await rmdir(guard);
                }
                catch (error: unknown) {
                    this.degrade(rotationRecord('guard-release', 'failed', guard), error);
                    throw error;
                }
            }
        }
    }

    public async write(action: TrashAction, sessionId: SessionId | null, stage: string, result: string, reason: unknown = null): Promise<void> {
        const record: OperationRecord = { ts: new Date().toISOString(), action, sessionId, stage, result,
            reason: getReason(reason) };
        try {
            if (this.home === null || this.home === undefined) {
                let id: SessionId | undefined;
                if (sessionId !== null && sessionId !== undefined) {
                    id = sessionId;
                }
                this.home = await this.locateHome(id);
            }
            const home: string = this.home;
            const file: string = join(home, 'logs', 'trash.log');
            let previous: Promise<void> | undefined = WRITERS.get(file);
            if (previous === null || previous === undefined) {
                previous = Promise.resolve();
            }
            const writing: Promise<void> = previous.then(async (): Promise<void> => {
                if (!await this.isCanonicalPath(home)) {
                    throw new Error('Unsafe operation log home');
                }
                const directory: string = join(home, 'logs');
                await mkdir(directory, { recursive: true, mode: 0o700 });
                if (!await this.isCanonicalPath(directory) || !(await lstat(directory)).isDirectory()) {
                    throw new Error('Unsafe operation log directory');
                }
                await this.rotate(file);
                await this.append(file, record);
            });
            const settled: Promise<void> = writing.catch((): void => { });
            WRITERS.set(file, settled);
            try {
                await writing;
            }
            finally {
                if (WRITERS.get(file) === settled) {
                    WRITERS.delete(file);
                }
            }
        }
        catch (error: unknown) {
            this.degrade(record, error);
        }
    }
}
/** Type guard exception: a non-nullish JavaScript value permits property lookup,
 * including boxed primitives. Do not probe `code` here: preserve getters and lookup order.
 */
function isErrorPropertyReceiver(error: unknown): error is {
    code?: unknown;
} {
    return error !== null && error !== undefined;
}

function getErrorCode(error: unknown): unknown {
    if (isErrorPropertyReceiver(error)) {
        return error.code;
    }
    if (error === null) {
        throw new TypeError("Cannot read properties of null (reading 'code')");
    }
    throw new TypeError("Cannot read properties of undefined (reading 'code')");
}
/** Same Error message and enumerable code as the former annotated Error instance. */
class OperationLogIdentityError extends Error {
    public readonly code: string = 'ELOGMOVED';
    public constructor() { super('Operation log identity changed'); }
}

function isRetryableLogError(error: unknown): boolean {
    const code: unknown = getErrorCode(error);
    return code === 'ENOENT' || code === 'EEXIST' || code === 'ELOGMOVED';
}

function getEvictedArchive(oldest: BigIntStats | undefined): string {
    if (oldest) {
        return `trash.log.${KEEP}`;
    }
    return 'none';
}

function getReason(reason: unknown): string | null {
    if (reason === null || reason === undefined) {
        return null;
    }
    return describe(reason);
}
