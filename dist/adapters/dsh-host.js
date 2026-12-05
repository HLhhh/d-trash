var __runInitializers = (this && this.__runInitializers) || function (thisArg, initializers, value) {
    var useValue = arguments.length > 2;
    for (var i = 0; i < initializers.length; i++) {
        value = useValue ? initializers[i].call(thisArg, value) : initializers[i].call(thisArg);
    }
    return useValue ? value : void 0;
};
var __esDecorate = (this && this.__esDecorate) || function (ctor, descriptorIn, decorators, contextIn, initializers, extraInitializers) {
    function accept(f) { if (f !== void 0 && typeof f !== "function") throw new TypeError("Function expected"); return f; }
    var kind = contextIn.kind, key = kind === "getter" ? "get" : kind === "setter" ? "set" : "value";
    var target = !descriptorIn && ctor ? contextIn["static"] ? ctor : ctor.prototype : null;
    var descriptor = descriptorIn || (target ? Object.getOwnPropertyDescriptor(target, contextIn.name) : {});
    var _, done = false;
    for (var i = decorators.length - 1; i >= 0; i--) {
        var context = {};
        for (var p in contextIn) context[p] = p === "access" ? {} : contextIn[p];
        for (var p in contextIn.access) context.access[p] = contextIn.access[p];
        context.addInitializer = function (f) { if (done) throw new TypeError("Cannot add initializers after decoration has completed"); extraInitializers.push(accept(f || null)); };
        var result = (0, decorators[i])(kind === "accessor" ? { get: descriptor.get, set: descriptor.set } : descriptor[key], context);
        if (kind === "accessor") {
            if (result === void 0) continue;
            if (result === null || typeof result !== "object") throw new TypeError("Object expected");
            if (_ = accept(result.get)) descriptor.get = _;
            if (_ = accept(result.set)) descriptor.set = _;
            if (_ = accept(result.init)) initializers.unshift(_);
        }
        else if (_ = accept(result)) {
            if (kind === "field") initializers.unshift(_);
            else descriptor[key] = _;
        }
    }
    if (target) Object.defineProperty(target, contextIn.name, descriptor);
    done = true;
};
import { Service } from '@deepseek-ai/cordis';
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain';
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol';
import { z } from 'zod';
import Schema from '@deepseek-ai/schemastery';
import { TrashCore } from '../core/trash-core.js';
import { sessionReader, sessionServices, llmService, transcriptReader } from './dsh-bridges.js';
import { OperationLog } from '../core/operation-log.js';
import { NativeSystemTrash } from './os/system-trash.js';
import { acquireWriteLease } from './os/write-lease.js';
import { isCanonicalPath, retrySharing } from './os/fs-retry.js';
const trashDomain = defineDomain({
    name: 'trash',
    version: 1,
    tables: {
        trash: domainTable(z.object({
            trashedAt: z.number(),
            workspaceId: z.string().optional(),
            titleSnapshot: z.string().optional(),
            deferredAt: z.number().optional(),
            purge: z.union([
                z.object({ source: z.string(), dev: z.string(), ino: z.string(), moving: z.literal(true) }).strict(),
                z.object({ source: z.string(), target: z.string(), dev: z.string(), ino: z.string(),
                    logsDeleted: z.boolean(), deleting: z.boolean(), moving: z.literal(true).optional() }).strict(),
            ]).optional(),
        })),
    },
});
export const Config = Schema.object({
    distillDir: Schema.string().default(''),
});
let TrashService = (() => {
    let _classSuper = TypertRemoteService;
    let _instanceExtraInitializers = [];
    let _trashSession_decorators;
    let _restoreSession_decorators;
    let _removeFromTrash_decorators;
    let _emptyTrash_decorators;
    let _distillSession_decorators;
    let _listDistillFiles_decorators;
    let _listTrash_decorators;
    return class TrashService extends _classSuper {
        static {
            const _metadata = typeof Symbol === "function" && Symbol.metadata ? Object.create(_classSuper[Symbol.metadata] ?? null) : void 0;
            _trashSession_decorators = [Remote('trashSession')];
            _restoreSession_decorators = [Remote('restoreSession')];
            _removeFromTrash_decorators = [Remote('removeFromTrash')];
            _emptyTrash_decorators = [Remote('emptyTrash')];
            _distillSession_decorators = [Remote('distillSession')];
            _listDistillFiles_decorators = [Remote('listDistillFiles')];
            _listTrash_decorators = [Remote('listTrash')];
            __esDecorate(this, null, _trashSession_decorators, { kind: "method", name: "trashSession", static: false, private: false, access: { has: obj => "trashSession" in obj, get: obj => obj.trashSession }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _restoreSession_decorators, { kind: "method", name: "restoreSession", static: false, private: false, access: { has: obj => "restoreSession" in obj, get: obj => obj.restoreSession }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _removeFromTrash_decorators, { kind: "method", name: "removeFromTrash", static: false, private: false, access: { has: obj => "removeFromTrash" in obj, get: obj => obj.removeFromTrash }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _emptyTrash_decorators, { kind: "method", name: "emptyTrash", static: false, private: false, access: { has: obj => "emptyTrash" in obj, get: obj => obj.emptyTrash }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _distillSession_decorators, { kind: "method", name: "distillSession", static: false, private: false, access: { has: obj => "distillSession" in obj, get: obj => obj.distillSession }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _listDistillFiles_decorators, { kind: "method", name: "listDistillFiles", static: false, private: false, access: { has: obj => "listDistillFiles" in obj, get: obj => obj.listDistillFiles }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _listTrash_decorators, { kind: "method", name: "listTrash", static: false, private: false, access: { has: obj => "listTrash" in obj, get: obj => obj.listTrash }, metadata: _metadata }, null, _instanceExtraInitializers);
            if (_metadata) Object.defineProperty(this, Symbol.metadata, { enumerable: true, configurable: true, writable: true, value: _metadata });
        }
        static Config = Config;
        static inject = ['typert', 'storageDomain', 'workspaceRegistry', 'sessionPersistence'];
        core = __runInitializers(this, _instanceExtraInitializers);
        constructor(ctx, config = { distillDir: '' }, dependencies = {}) {
            super(ctx, 'trash', { namespace: 'trash' });
            const optionalPersistence = () => this.ctx.get('sessionPersistence');
            const persistence = () => {
                const persistence = optionalPersistence();
                if (!persistence)
                    throw new Error('TrashService requires sessionPersistence');
                return persistence;
            };
            const services = sessionServices(ctx);
            this.core = new TrashCore({
                openTable: () => this.ctx.storageDomain.open(trashDomain),
                archives: () => {
                    const registry = this.ctx.get('workspaceRegistry');
                    if (registry === undefined)
                        throw new Error('TrashService requires workspaceRegistry');
                    return registry;
                },
                sessions: persistence,
                optionalSessions: optionalPersistence,
                systemTrash: new NativeSystemTrash(),
                writeLease: acquireWriteLease,
                fileSystem: { isCanonicalPath, retrySharing },
                removal: { emit: (event, id) => this.ctx.emit(event, id) },
                operationLog: home => new OperationLog(home, line => this.ctx.logger.info(line), isCanonicalPath),
                warn: line => this.ctx.logger.warn(line),
                distill: {
                    ...dependencies,
                    reader: home => dependencies.reader ?? sessionReader(persistence, id => home.home(id)),
                    resolveAgent: dependencies.resolveAgent ?? services.resolveAgent,
                    llm: dependencies.llm ?? llmService(ctx),
                    transcript: dependencies.transcript ?? transcriptReader(persistence),
                },
            }, config);
            ctx.effect(() => () => this.core.dispose());
        }
        /** Cordis class-plugin apply hook. Return immediately; never await maintenance. */
        [Service.init]() { this.core.start(); }
        /**
         * Observable trash = marker ∩ archived. Native unarchive bypasses our lock;
         * listTrash reconciles markers left by later native writes. Check both sides
         * of put so a native unarchive during this operation is compensated now.
         */
        async trashSession(sessionId) {
            return this.core.trashSession(sessionId);
        }
        /** Remove the marker before unarchiving; restore it only if still archived. */
        async restoreSession(sessionId) {
            return this.core.restoreSession(sessionId);
        }
        /** Move to system trash, fenced against all other plugin operations and recovery. */
        async removeFromTrash(sessionId) {
            return this.core.removeFromTrash(sessionId);
        }
        /** Each item commits independently; failures retain markers and name their stages. */
        async emptyTrash() {
            return this.core.emptyTrash();
        }
        async distillSession(sessionId) {
            return this.core.distillSession(sessionId);
        }
        async listDistillFiles() {
            return this.core.listDistillFiles();
        }
        /** Reconcile normal markers; retain purge receipts as retryable diagnostics. */
        async listTrash() {
            return this.core.listTrash();
        }
    };
})();
/** Host-only owner of trash markers and their archive/restore operations. */
export default TrashService;
