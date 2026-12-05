import { SessionDistiller, DistillError, distillFailureReason } from './distill.js';
import { dirname, isAbsolute, join } from 'node:path';
import { DistillFilesCatalog } from './distill-files.js';
import { AsyncLocalStorage } from 'node:async_hooks';
import { SessionPurger, PurgeError } from './purge.js';
import { TrashErrorCode, DeferredError } from './types.js';
/** Host-independent owner of trash markers and their archive/restore operations. */
export class TrashCore {
    ports;
    distillFiles;
    distilling = new Set();
    distiller;
    purger;
    operationLog;
    action = new AsyncLocalStorage();
    domainPromise;
    persistenceHome;
    sessions = new Map();
    writes = new Set();
    boundary = Promise.resolve();
    isStopped = false;
    startupTimer;
    isStartupStarted = false;
    startupSettled = new Set();
    constructor(ports, config) {
        this.ports = ports;
        this.purger = new SessionPurger((id) => ports.sessions().stat(id), (id, stage) => this.report(id, stage, 'ok'), ports.systemTrash, ports.writeLease, ports.fileSystem);
        this.operationLog = ports.operationLog((id) => this.logHome(id));
        const dependencies = ports.distill;
        this.distiller = new SessionDistiller(dependencies.reader({ home: (id) => this.purger.home(id), homeFromSource: (source) => this.purger.homeFromSource(source) }), dependencies.resolveAgent, config.distillDir, dependencies.timeoutMs, dependencies.writeArtifact, dependencies.llm, dependencies.transcript);
        this.distillFiles = new DistillFilesCatalog(() => this.logHome(), config.distillDir, async () => {
            const directories = [];
            for (const snapshot of await ports.sessions().list()) {
                try {
                    const protectedHome = await this.purger.home(snapshot.header.id);
                    directories.push({ directory: join(dirname(protectedHome), 'd-trash-distill'), protectedHome });
                    if (snapshot.header.cwd && isAbsolute(snapshot.header.cwd)) {
                        directories.push({
                            directory: join(snapshot.header.cwd, 'd-trash-distill'), protectedHome
                        });
                    }
                }
                catch { /* an unvalidated session cannot authorize a directory scan */ }
            }
            return directories;
        }, () => this.warnDistillCatalog());
    }
    async dispose() {
        this.isStopped = true;
        this.distiller.dispose();
        clearTimeout(this.startupTimer);
        await Promise.all([...this.sessions.values()]);
        await this.exclusive(async () => {
            // An unsuccessful open owns no handle; close failures still propagate.
            let opening;
            if (this.domainPromise !== null && this.domainPromise !== undefined) {
                opening = this.domainPromise.catch(() => undefined);
            }
            const domain = await opening;
            let closing;
            if (domain !== null && domain !== undefined) {
                closing = domain.close();
            }
            await closing;
        });
    }
    /** Return immediately; never await startup maintenance. */
    start() {
        if (this.isStartupStarted || this.isStopped) {
            return;
        }
        this.isStartupStarted = true;
        this.scheduleStartup(0);
    }
    scheduleStartup(delay) {
        if (this.isStopped) {
            return;
        }
        this.startupTimer = setTimeout(() => {
            if (this.isStopped) {
                return;
            }
            void this.retryDeferred().then((hasRetry) => {
                if (hasRetry) {
                    this.scheduleStartup(Math.min(30000, Math.max(1000, delay * 2)));
                }
            }).catch(async (error) => {
                await this.action.run('startup', () => this.report(null, 'scan', 'failed', error));
                this.scheduleStartup(Math.min(30000, Math.max(1000, delay * 2)));
            }).catch(() => { });
        }, delay);
        this.startupTimer.unref();
    }
    async retryDeferred() {
        // Dependency/domain readiness may lag apply. Retry safely with backoff.
        this.workspaceRegistry();
        this.ports.sessions();
        const ids = await this.exclusive(async () => [...(await this.domain()).table('trash').entries()]
            .filter(([id, record]) => record.deferredAt !== undefined && !record.purge && !this.startupSettled.has(id))
            .map(([id]) => id));
        let hasRetry = false;
        for (const id of ids) {
            if (this.isStopped) {
                break;
            }
            await this.exclusive(async () => {
                if (this.isStopped) {
                    return;
                }
                const record = (await this.domain()).table('trash').get(id);
                // Restore/list/re-trash can cancel between items. Receipts use recovery only.
                if (!record || record.deferredAt === undefined || record.purge) {
                    return;
                }
                try {
                    await this.operation('startup', id, () => this.purgeSession(id));
                    this.startupSettled.add(id);
                }
                catch (error) {
                    if (error instanceof DeferredError) {
                        this.startupSettled.add(id);
                    }
                    else {
                        hasRetry = true;
                    } // includes a persistence service that is not ready yet
                }
            });
        }
        return hasRetry;
    }
    /**
     * Observable trash = marker ∩ archived. Native unarchive bypasses our lock;
     * listTrash reconciles markers left by later native writes. Check both sides
     * of put so a native unarchive during this operation is compensated now.
     */
    async trashSession(sessionId) {
        return this.forSession(sessionId, () => this.operation('trashSession', sessionId, async () => {
            const table = (await this.domain()).table('trash');
            const registry = this.workspaceRegistry();
            const current = table.get(sessionId);
            if (current !== null && current !== undefined && current.purge) {
                throw new PurgeError(sessionId, 'gate', 'Deletion is pending; retry moving to system trash');
            }
            const wasArchived = registry.archivedSessionIds.includes(sessionId);
            // A rejection can follow the archive commit (e.g. stopActivity). Leave
            // that archive intact and propagate the failure without adding a marker.
            await registry.archiveSession(sessionId, { stopActivity: true });
            function unarchived() { return new Error('Session was unarchived while moving to trash'); }
            if (!registry.archivedSessionIds.includes(sessionId)) {
                return this.compensate(unarchived(), async () => { await table.delete(sessionId); });
            }
            try {
                await table.put(sessionId, { trashedAt: Date.now() });
            }
            catch (error) {
                return this.compensate(error, async () => {
                    // Never unarchive a committed marker, an existing native archive,
                    // or an unreadable/quarantined domain whose commit is uncertain.
                    if (!wasArchived && table.get(sessionId) === undefined) {
                        await registry.unarchiveSession(sessionId);
                    }
                });
            }
            if (!registry.archivedSessionIds.includes(sessionId)) {
                return this.compensate(unarchived(), async () => { await table.delete(sessionId); });
            }
        }));
    }
    /** Remove the marker before unarchiving; restore it only if still archived. */
    async restoreSession(sessionId) {
        return this.forSession(sessionId, () => this.operation('restoreSession', sessionId, async () => {
            const table = (await this.domain()).table('trash');
            const registry = this.workspaceRegistry();
            const record = table.get(sessionId);
            if (record !== null && record !== undefined && record.purge) {
                throw new PurgeError(sessionId, 'gate', 'Deletion is pending; session cannot be restored');
            }
            if (record !== null && record !== undefined && record.deferredAt !== undefined) {
                const { deferredAt: _, ...original } = record;
                await table.put(sessionId, original);
                return; // Cancel queued deletion; keep the session in ordinary trash.
            }
            await table.delete(sessionId);
            try {
                await registry.unarchiveSession(sessionId);
            }
            catch (error) {
                return this.compensate(error, async () => {
                    // A post-commit rejection must not reintroduce an active marker.
                    if (record !== undefined && registry.archivedSessionIds.includes(sessionId)) {
                        await table.put(sessionId, record);
                    }
                });
            }
        }));
    }
    /** Move to system trash, fenced against all other plugin operations and recovery. */
    async removeFromTrash(sessionId) {
        return this.exclusive(() => this.operation('removeFromTrash', sessionId, async () => {
            await this.recoverStaging();
            return this.purgeSession(sessionId);
        }));
    }
    /** Each item commits independently; failures retain markers and name their stages. */
    async emptyTrash() {
        let deleted = 0;
        let failed = 0;
        let deferred = 0;
        return this.exclusive(() => this.operation('emptyTrash', null, async () => {
            await this.recoverStaging();
            const ids = [...(await this.domain()).table('trash').keys()];
            const failures = [];
            for (const id of ids) {
                try {
                    if (await this.operation('emptyTrash', id, () => this.purgeSession(id))) {
                        deleted++;
                    }
                }
                catch (error) {
                    if (error instanceof DeferredError) {
                        deferred++;
                    }
                    else {
                        failures.push(error);
                        failed++;
                    }
                }
            }
            if (failures.length) {
                throw new AggregateError(failures, `Move to system trash: ${deleted} deleted, ${failed} failed, ${deferred} queued: ${failures.map(String).join('; ')}`);
            }
            if (deferred) {
                throw new DeferredError(`Move to system trash: ${deleted} deleted, 0 failed, ${deferred} queued`, undefined);
            }
            return deleted;
        }, 'summary', () => `${deleted} deleted, ${failed} failed, ${deferred} queued`));
    }
    async distillSession(sessionId) {
        if (this.distilling.has(sessionId)) {
            const error = new DistillError('gate', sessionId, 'Already distilling this session; wait for the running task');
            await this.operationLog.write('distill', sessionId, 'failed', 'failed', distillFailureReason(error));
            throw error;
        }
        this.distilling.add(sessionId);
        try {
            return await this.forSession(sessionId, async () => {
                await this.operationLog.write('distill', sessionId, 'started', 'ok');
                try {
                    if (this.isStopped) {
                        throw new Error('Trash Host is unloading');
                    }
                    const record = (await this.domain()).table('trash').get(sessionId);
                    if (record !== null && record !== undefined && (record.purge || record.deferredAt !== undefined)) {
                        throw new Error('Session has pending cleanup');
                    }
                    const result = await this.distiller.run(sessionId);
                    try {
                        await this.distillFiles.remember(dirname(result.path), await this.logHome(sessionId));
                    }
                    catch {
                        this.warnDistillCatalog();
                    }
                    await this.operationLog.write('distill', sessionId, 'completed', 'ok', result.mode);
                    return result;
                }
                catch (error) {
                    let failure;
                    if (error instanceof DistillError) {
                        failure = error;
                    }
                    else {
                        failure = new DistillError('gate', sessionId, error);
                    }
                    let reason;
                    try {
                        reason = distillFailureReason(failure);
                    }
                    catch {
                        reason = `Distill [${failure.stage}]: error reason could not be normalized`;
                    }
                    await this.operationLog.write('distill', sessionId, 'failed', 'failed', reason);
                    throw failure;
                }
            }, true);
        }
        finally {
            this.distilling.delete(sessionId);
        }
    }
    warnDistillCatalog() {
        try {
            this.ports.warn('Saved distill artifact, but directory catalog update failed');
        }
        catch { /* best effort */ }
    }
    async listDistillFiles() {
        return this.distillFiles.list();
    }
    async report(sessionId, stage, result, error) {
        let action = this.action.getStore();
        if (action === null || action === undefined) {
            action = 'removeFromTrash';
        }
        await this.operationLog.write(action, sessionId, stage, result, error);
    }
    operation(action, id, job, stage = 'complete', reason) {
        return this.action.run(action, async () => {
            let sessionId;
            if (id !== null && id !== undefined) {
                sessionId = id;
            }
            await this.operationLog.prepare(sessionId);
            try {
                const result = await job();
                let description;
                if (reason !== null && reason !== undefined) {
                    description = reason();
                }
                await this.report(id, stage, 'ok', description);
                return result;
            }
            catch (error) {
                let result = 'failed';
                if (error instanceof DeferredError) {
                    result = 'deferred';
                }
                await this.report(id, stage, result, error);
                throw error;
            }
        });
    }
    /** Use already-open receipts after rename, otherwise obtain an actual stat.
     * list supplies candidate ids only; it never authorizes a guessed log path.
     */
    async logHome(id) {
        // Reuse only a home previously validated from stat/source, including when
        // a stale Client re-trashes a session whose logs have already been deleted.
        if (this.persistenceHome) {
            return this.persistenceHome;
        }
        let opening;
        if (this.domainPromise !== null && this.domainPromise !== undefined) {
            opening = this.domainPromise.catch(() => undefined);
        }
        const domain = await opening;
        let table;
        if (domain !== null && domain !== undefined) {
            table = domain.table('trash');
        }
        let source;
        if (id !== undefined && table !== null && table !== undefined) {
            const record = table.get(id);
            if (record !== null && record !== undefined && record.purge !== null && record.purge !== undefined) {
                source = record.purge.source;
            }
        }
        if (source) {
            try {
                return this.persistenceHome = await this.purger.homeFromSource(source);
            }
            catch { /* try stat */ }
        }
        if (id !== undefined) {
            try {
                return this.persistenceHome = await this.purger.home(id);
            }
            catch { /* try other evidence */ }
        }
        let entries = [];
        if (table !== null && table !== undefined) {
            const stored = table.entries();
            if (stored !== null && stored !== undefined) {
                entries = stored;
            }
        }
        for (const [candidate, record] of entries) {
            try {
                if (record.purge) {
                    return this.persistenceHome = await this.purger.homeFromSource(record.purge.source);
                }
                else {
                    return this.persistenceHome = await this.purger.home(candidate);
                }
            }
            catch { /* another receipt/session may still locate this Host's home */ }
        }
        const persistence = this.ports.optionalSessions();
        if (persistence) {
            for (const snapshot of await persistence.list()) {
                try {
                    return this.persistenceHome = await this.purger.home(snapshot.header.id);
                }
                catch { /* skip unreliable locations */ }
            }
        }
        throw new Error('No reliable stat-derived home for operation log');
    }
    /** Any purge/empty first resumes durable intents, including move-before-crash.
     * deleteStaged validates the sibling staging path for every receipt; invalid
     * (including legacy in-root) targets keep their marker for diagnosis.
     */
    async recoverStaging() {
        const table = (await this.domain()).table('trash');
        for (const [id, record] of [...table.entries()]) {
            if (!record.purge) {
                continue;
            }
            const intent = { ...record.purge };
            await this.action.run('recovery', async () => {
                await this.operationLog.prepare(id);
                try {
                    const result = await this.purger.deleteStaged(id, intent, (purge) => table.put(id, { ...record, purge: { ...purge } }));
                    if (result.status === 'unmoved') {
                        const { purge: _, ...original } = record;
                        await table.put(id, original);
                    }
                    await this.report(id, 'recovery', result.status);
                }
                catch (error) {
                    await this.report(id, 'recovery', 'failed', error);
                }
            });
        }
    }
    async purgeSession(sessionId) {
        if (this.distilling.has(sessionId)) {
            throw new PurgeError(sessionId, 'gate', 'Session is distilling; wait for the running task');
        }
        const table = (await this.domain()).table('trash');
        const registry = this.workspaceRegistry();
        let record = table.get(sessionId);
        let home;
        let stage = 'gate';
        try {
            if (!record) {
                throw new Error('Session is not in trash');
            }
            if (!record.purge) {
                const original = record;
                function gate() {
                    if (!table.get(sessionId) || !registry.archivedSessionIds.includes(sessionId)) {
                        throw new Error('Session must be in trash and still archived');
                    }
                }
                const moved = await this.purger.move(sessionId, gate, async (purge) => {
                    const { deferredAt: _, ...started } = original;
                    await table.put(sessionId, { ...started, purge: { ...purge } });
                });
                if (moved === 'logs-absent') {
                    await this.report(sessionId, 'logs-absent', 'ok', 'stat returned undefined; local logs already absent; cleaning records only');
                }
                record = table.get(sessionId);
                if (record === undefined) {
                    throw new TypeError("Cannot read properties of undefined (reading 'purge')");
                }
                if (record === null) {
                    throw new TypeError("Cannot read properties of null (reading 'purge')");
                }
            }
            if (record.purge) {
                stage = 'moved-to-trash';
                const intent = { ...record.purge };
                const startedRecord = record;
                const result = await this.purger.deleteStaged(sessionId, intent, (purge) => table.put(sessionId, { ...startedRecord, purge: { ...purge } }));
                if (result.status !== 'deleted') {
                    throw new Error('Move did not commit; retry moving to system trash');
                }
                home = result.home;
            }
            stage = 'detach';
            const failures = [];
            for (const workspace of registry.list()) {
                try {
                    if (!workspace.sessionIds.includes(sessionId)) {
                        continue;
                    }
                    await workspace.detachSession(sessionId);
                    await this.report(sessionId, 'detach', 'ok');
                }
                catch (error) {
                    failures.push(error);
                    await this.report(sessionId, 'detach', 'failed', error);
                }
            }
            if (failures.length) {
                throw new AggregateError(failures, failures.map(String).join('; '));
            }
            stage = 'unarchive';
            await registry.unarchiveSession(sessionId);
            await this.report(sessionId, stage, 'ok');
            stage = 'marker';
            await table.delete(sessionId);
            await this.report(sessionId, stage, 'ok');
            await this.notifyRemoved(sessionId);
            try {
                let projectionHome;
                if (home === null || home === undefined) {
                    projectionHome = await this.logHome(sessionId);
                }
                else {
                    projectionHome = home;
                }
                await this.purger.clearProjection(sessionId, projectionHome);
                await this.report(sessionId, 'projection', 'ok');
            }
            catch (error) {
                await this.report(sessionId, 'projection', 'warning', error);
            }
            return true;
        }
        catch (error) {
            let failure;
            if (error instanceof PurgeError) {
                failure = error;
            }
            else {
                failure = new PurgeError(sessionId, stage, error);
            }
            await this.report(sessionId, failure.stage, 'failed', failure);
            const current = table.get(sessionId);
            if (failure.stage === 'lock' && failure.code === TrashErrorCode.SessionLockBusy
                && current && !current.purge && registry.archivedSessionIds.includes(sessionId)) {
                try {
                    let deferredAt = current.deferredAt;
                    if (deferredAt === null || deferredAt === undefined) {
                        deferredAt = Date.now();
                    }
                    await table.put(sessionId, { ...current, deferredAt });
                }
                catch (saveError) {
                    const rejected = new PurgeError(sessionId, 'deferred', saveError);
                    await this.report(sessionId, 'deferred', 'failed', rejected);
                    throw rejected;
                }
                await this.report(sessionId, 'deferred', 'ok', failure);
                throw new DeferredError(`Queued for deletion after DSH restart: ${failure.message}`, failure);
            }
            throw failure;
        }
    }
    /** Both system-trash and absent-log cleanup reach here only after marker commit.
     * This is a notification, not a registry mutation or a deletion receipt.
     */
    async notifyRemoved(sessionId) {
        try {
            this.ports.removal.emit('api-session/removed', sessionId);
        }
        catch (error) {
            await this.report(sessionId, 'removed', 'warning', error);
            return;
        }
        await this.report(sessionId, 'removed', 'ok');
    }
    /** Reconcile normal markers; retain purge receipts as retryable diagnostics. */
    async listTrash() {
        // Keep the admitted call's dependency available while disposal waits for it.
        const registry = this.workspaceRegistry();
        // Share concurrent first opens (including failures) before taking the
        // write fence. Cleanup must not delete a later trashSession's new marker.
        const opening = this.domain();
        return this.exclusive(async () => {
            const table = (await opening).table('trash');
            for (;;) {
                const archived = new Set(registry.archivedSessionIds);
                const entries = [...table.entries()];
                const stale = entries.filter(([id, record]) => !record.purge && !archived.has(id)).map(([id]) => id);
                if (!stale.length) {
                    return entries.map(([id, record]) => {
                        const { purge, deferredAt, ...visible } = record;
                        let purgeFields = {};
                        if (purge) {
                            purgeFields = { purgePending: true };
                        }
                        let deferredFields = {};
                        if (deferredAt !== undefined && !purge) {
                            deferredFields = { deferred: true };
                        }
                        return [id, { ...visible, ...purgeFields, ...deferredFields }];
                    });
                }
                await table.deleteMany(stale);
                // Native unarchive can run during persistence; check again before
                // returning. Plugin writes remain fenced for the complete cleanup.
            }
        });
    }
    domain() {
        if (this.domainPromise) {
            return this.domainPromise;
        }
        const opening = Promise.resolve().then(() => this.ports.openTable())
            .catch((error) => {
            if (this.domainPromise === opening) {
                this.domainPromise = undefined;
            }
            throw error;
        });
        this.domainPromise = opening;
        return opening;
    }
    /** Register synchronously so later calls cannot overtake an awaiting job. */
    forSession(sessionId, job, isBackground = false) {
        if (!isBackground && this.distilling.has(sessionId)) {
            return Promise.reject(new Error('Session is distilling; wait for the running task'));
        }
        const result = Promise.all([this.boundary, this.sessions.get(sessionId)]).then(job);
        const settled = result.then(() => { }, () => { });
        this.sessions.set(sessionId, settled);
        if (!isBackground) {
            this.writes.add(settled);
        }
        void settled.then(() => {
            this.writes.delete(settled);
            if (this.sessions.get(sessionId) === settled) {
                this.sessions.delete(sessionId);
            }
        });
        return result;
    }
    /** Fence earlier writes; generation waits remain outside the mutation boundary. */
    exclusive(job) {
        const result = Promise.all([this.boundary, ...this.writes]).then(job);
        this.boundary = result.then(() => { }, () => { });
        return result;
    }
    async compensate(error, rollback) {
        try {
            await rollback();
        }
        catch (recoveryError) {
            throw new AggregateError([error, recoveryError], 'Trash operation and compensation failed', { cause: error });
        }
        throw error;
    }
    workspaceRegistry() {
        return this.ports.archives();
    }
}
