// STYLE.md exception: Promise/async-await and generic types retain the existing asynchronous contracts.
import { constants } from 'node:fs';
import { lstat, mkdir, open, rename, rmdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
// Fixed policy, independent of the Host environment. KEEP counts archives,
// in addition to the active file. A whole record may overshoot MAX_BYTES.
export const MAX_BYTES = 4 * 1024 * 1024;
export const KEEP = 3;
// Share queues across service instances in this process. O_APPEND prevents
// overwrite; rotation never truncates a file, including an already-open inode.
const WRITERS = new Map();
function describe(reason) {
    try {
        return String(reason);
    }
    catch {
        return 'Unprintable operation error';
    }
}
async function regular(file, isCanonicalPath) {
    const info = await lstat(file, { bigint: true }).catch((error) => {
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
function rotationRecord(stage, result, reason) {
    return { ts: new Date().toISOString(), action: 'log-rotate', sessionId: null, stage, result, reason };
}
/** Best effort only: neither discovery, I/O, nor the fallback logger may throw. */
export class OperationLog {
    locateHome;
    fallback;
    isCanonicalPath;
    home;
    constructor(locateHome, fallback, isCanonicalPath) {
        this.locateHome = locateHome;
        this.fallback = fallback;
        this.isCanonicalPath = isCanonicalPath;
    }
    /** Capture stat's home before a purge can rename/remove its source. */
    async prepare(id) {
        try {
            if (this.home === null || this.home === undefined) {
                this.home = await this.locateHome(id);
            }
        }
        catch { /* write retries and reports the failure */ }
    }
    degrade(record, error) {
        try {
            this.fallback(JSON.stringify({ ...record, logError: describe(error) }));
        }
        catch { /* best effort */ }
    }
    async append(file, record) {
        const line = Buffer.from(JSON.stringify(record) + '\n', 'utf8');
        // Other processes can rename/create the active path between lstat/open.
        // Retry only before writing, so a successful append is never duplicated.
        for (let attempt = 0;; attempt++) {
            try {
                const before = await regular(file, this.isCanonicalPath);
                let posixFlags = 0;
                if (process.platform !== 'win32') {
                    posixFlags = constants.O_NOFOLLOW | constants.O_NONBLOCK;
                }
                let exclusiveFlags = constants.O_EXCL;
                if (before) {
                    exclusiveFlags = 0;
                }
                const handle = await open(file, constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND
                    | exclusiveFlags | posixFlags, 0o600);
                try {
                    const held = await handle.stat({ bigint: true });
                    const current = await regular(file, this.isCanonicalPath);
                    if (!held.isFile() || !current || held.ino !== current.ino || held.dev !== current.dev) {
                        const error = new OperationLogIdentityError();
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
            catch (error) {
                if (attempt >= 24 || !isRetryableLogError(error)) {
                    throw error;
                }
                await setTimeout(20);
            }
        }
    }
    async rotate(file) {
        const before = await regular(file, this.isCanonicalPath);
        if (!before || before.size <= BigInt(MAX_BYTES)) {
            return;
        }
        // Only rotation needs this cooperative cross-process guard. Appends may
        // still finish through old handles after rename, so this is NOT a
        // cross-process append/rotation transaction. Never steal a stale guard.
        const guard = `${file}.rotate`;
        let isAcquired = false;
        let stage = 'guard';
        try {
            for (let attempt = 0;; attempt++) {
                try {
                    await mkdir(guard, { mode: 0o700 });
                    isAcquired = true;
                    break;
                }
                catch (error) {
                    if (getErrorCode(error) !== 'EEXIST' || attempt >= 24) {
                        throw error;
                    }
                    await setTimeout(20);
                }
            }
            // A competing rotator may already have replaced the oversized file.
            const current = await regular(file, this.isCanonicalPath);
            if (!current || current.size <= BigInt(MAX_BYTES)) {
                return;
            }
            // Validate ALL archive paths before deleting or renaming anything.
            stage = 'validate';
            for (let i = 1; i <= KEEP; i++) {
                await regular(`${file}.${i}`, this.isCanonicalPath);
            }
            stage = `delete:${KEEP}`;
            const oldest = await regular(`${file}.${KEEP}`, this.isCanonicalPath);
            if (oldest) {
                await unlink(`${file}.${KEEP}`);
            }
            for (let i = KEEP - 1; i >= 0; i--) {
                let source = file;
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
        catch (error) {
            this.degrade(rotationRecord(stage, 'failed', `archives=1..${KEEP}; ${describe(error)}`), error);
            throw error;
        }
        finally {
            if (isAcquired) {
                try {
                    await rmdir(guard);
                }
                catch (error) {
                    this.degrade(rotationRecord('guard-release', 'failed', guard), error);
                    throw error;
                }
            }
        }
    }
    async write(action, sessionId, stage, result, reason = null) {
        const record = { ts: new Date().toISOString(), action, sessionId, stage, result,
            reason: getReason(reason) };
        try {
            if (this.home === null || this.home === undefined) {
                let id;
                if (sessionId !== null && sessionId !== undefined) {
                    id = sessionId;
                }
                this.home = await this.locateHome(id);
            }
            const home = this.home;
            const file = join(home, 'logs', 'trash.log');
            let previous = WRITERS.get(file);
            if (previous === null || previous === undefined) {
                previous = Promise.resolve();
            }
            const writing = previous.then(async () => {
                if (!await this.isCanonicalPath(home)) {
                    throw new Error('Unsafe operation log home');
                }
                const directory = join(home, 'logs');
                await mkdir(directory, { recursive: true, mode: 0o700 });
                if (!await this.isCanonicalPath(directory) || !(await lstat(directory)).isDirectory()) {
                    throw new Error('Unsafe operation log directory');
                }
                await this.rotate(file);
                await this.append(file, record);
            });
            const settled = writing.catch(() => { });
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
        catch (error) {
            this.degrade(record, error);
        }
    }
}
/** Type guard exception: a non-nullish JavaScript value permits property lookup,
 * including boxed primitives. Do not probe `code` here: preserve getters and lookup order.
 */
function isErrorPropertyReceiver(error) {
    return error !== null && error !== undefined;
}
function getErrorCode(error) {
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
    code = 'ELOGMOVED';
    constructor() { super('Operation log identity changed'); }
}
function isRetryableLogError(error) {
    const code = getErrorCode(error);
    return code === 'ENOENT' || code === 'EEXIST' || code === 'ELOGMOVED';
}
function getEvictedArchive(oldest) {
    if (oldest) {
        return `trash.log.${KEEP}`;
    }
    return 'none';
}
function getReason(reason) {
    if (reason === null || reason === undefined) {
        return null;
    }
    return describe(reason);
}
