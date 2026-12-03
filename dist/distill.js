import { mkdir, lstat, open, realpath, unlink } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { compressTranscript } from './distill-transcript.js';
import { distillTurn, DistillTurnError, validateSummary } from './distill-turn.js';
export class DistillError extends Error {
    stage;
    mode;
    constructor(stage, id, reason, mode) {
        super(`Distill [${stage}] (${id})${mode ? ` [mode=${mode}]` : ''}: ${reason instanceof Error ? reason.message : String(reason)}`, { cause: reason });
        this.stage = stage;
        this.mode = mode;
    }
}
/** Keep diagnostic messages/causes; discard body-bearing fields and echoed payloads. */
export function distillFailureReason(error) {
    const seen = new Set(), messages = [], payloads = new Set();
    const collectPayload = (value, visited = new Set()) => {
        if (visited.has(value))
            return;
        visited.add(value);
        if (typeof value === 'string' && value.trim())
            payloads.add(value);
        else if (value && typeof value === 'object') {
            for (const property of Object.values(Object.getOwnPropertyDescriptors(value))) {
                if ('value' in property)
                    collectPayload(property.value, visited);
            }
        }
    };
    let value = error;
    while (value !== undefined && !seen.has(value)) {
        seen.add(value);
        const object = value !== null && typeof value === 'object' ? value : undefined;
        if (object)
            for (const [key, property] of Object.entries(Object.getOwnPropertyDescriptors(object))) {
                if (/^(transcript|summary|prompt|response|body|content|credential|apiKey|token)$/i.test(key) && 'value' in property)
                    collectPayload(property.value);
            }
        try {
            messages.push(typeof object?.message === 'string' ? object.message : typeof value === 'string' ? value : 'Unknown distillation error');
        }
        catch {
            messages.push('Error message unavailable');
        }
        try {
            value = object?.cause;
        }
        catch {
            messages.push('Error cause unavailable');
            break;
        }
    }
    const normalized = [];
    for (let message of messages) {
        for (const payload of [...payloads].sort((a, b) => b.length - a.length))
            message = message.split(payload).join('[body omitted]');
        // A provider may append labelled text or a Markdown/transcript block to its diagnosis.
        message = message.replace(/\b(?:transcript|summary|prompt|response\s*body|body|content|credential|api[_ -]?key|token)\s*[:=][\s\S]*/gi, '[body omitted]')
            .replace(/\r?\n(?=(?:#{1,6}\s|```|(?:user|assistant|system)\s*:))[\s\S]*/gi, ' [body block omitted]');
        if (!normalized.some(previous => previous.includes(message)))
            normalized.push(message);
    }
    return normalized.join('; cause: ') || 'Unknown distillation error';
}
/** Abort waiting even for a defective injected service; consume late rejection. */
export async function abortable(job, signal) {
    if (signal.aborted) {
        void job.catch(() => { });
        signal.throwIfAborted();
    }
    let listener;
    const aborted = new Promise((_, reject) => {
        listener = () => reject(signal.reason);
        signal.addEventListener('abort', listener, { once: true });
    });
    try {
        return await Promise.race([job, aborted]);
    }
    finally {
        signal.removeEventListener('abort', listener);
    }
}
const within = (parent, child) => {
    const tail = relative(parent, child);
    return !tail || (!tail.startsWith(`..${sep}`) && tail !== '..' && !isAbsolute(tail));
};
/** Re-evaluate the nearest existing parent before any directory creation.
 * A rejected path is only reported; never guess which directories to remove.
 */
export async function validateOutputParent(directory, protectedHome, requireExisting = false) {
    let parent = directory;
    for (;;) {
        try {
            await lstat(parent);
            break;
        }
        catch (error) {
            if (requireExisting || error.code !== 'ENOENT')
                throw error;
            const upper = resolve(parent, '..');
            if (upper === parent)
                throw error;
            parent = upper;
        }
    }
    if (await realpath(parent) !== parent || !(await lstat(parent)).isDirectory())
        throw new Error('Output parent must be a canonical directory');
    if (protectedHome && (within(protectedHome, directory) || within(protectedHome, parent)))
        throw new Error('Output must be outside the DSH persistence home');
}
/** Initial selection only; every candidate keeps the same canonical/home gates. */
export async function selectDistillDirectory(source, configured = '') {
    const candidates = configured ? [configured] : source.cwd && isAbsolute(source.cwd)
        ? [join(source.cwd, 'd-trash-distill')] : [];
    if (source.protectedHome)
        candidates.push(join(dirname(source.protectedHome), 'd-trash-distill'));
    const failures = [];
    for (const candidate of candidates) {
        try {
            if (!isAbsolute(candidate))
                throw new Error('distillDir must be an absolute path');
            const directory = resolve(candidate);
            await validateOutputParent(directory, source.protectedHome);
            return directory;
        }
        catch (error) {
            failures.push(error);
        }
    }
    throw new Error('产物默认目录位于 DSH 持久化目录内或不可用，请配置 distillDir 到绝对目录 / Output directory is protected or unavailable; configure an absolute distillDir outside the DSH persistence home', { cause: new AggregateError(failures, failures.map(String).join('; ')) });
}
/** In-session question + artifact lifecycle. No marker/Workspace write APIs. */
export class SessionDistiller {
    read;
    resolveAgent;
    directory;
    timeoutMs;
    writeArtifact;
    llm;
    readTranscript;
    stop = new AbortController();
    constructor(read, resolveAgent, directory = '', timeoutMs = 300_000, writeArtifact = (handle, content, signal) => handle.writeFile(content, { encoding: 'utf8', signal }), llm, readTranscript) {
        this.read = read;
        this.resolveAgent = resolveAgent;
        this.directory = directory;
        this.timeoutMs = timeoutMs;
        this.writeArtifact = writeArtifact;
        this.llm = llm;
        this.readTranscript = readTranscript;
    }
    dispose() { this.stop.abort(new Error('Trash Host is unloading')); }
    async run(id) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(new Error('Distillation timed out')), this.timeoutMs);
        timer.unref();
        const stopping = () => controller.abort(this.stop.signal.reason);
        this.stop.signal.addEventListener('abort', stopping, { once: true });
        if (this.stop.signal.aborted)
            stopping();
        const signal = controller.signal;
        let stage = 'read';
        let mode;
        try {
            signal.throwIfAborted();
            const source = await abortable(this.read(id, signal), signal);
            if (source.id !== id)
                throw new Error('Reader returned a different session');
            stage = 'path';
            const directory = await selectDistillDirectory(source, this.directory);
            stage = 'resolve';
            let found;
            try {
                found = await abortable(Promise.resolve().then(() => this.resolveAgent(id)), signal);
                signal.throwIfAborted();
                if ('error' in found)
                    throw found.error;
            }
            catch (error) {
                signal.throwIfAborted();
                if (!this.llm || !this.readTranscript)
                    throw error;
                mode = 'llm';
            }
            let body = '', provider, model, requestId;
            let transcript = null;
            let exclusions;
            if (mode !== 'llm') {
                mode = 'session';
                const agent = found && 'agent' in found ? found.agent : undefined;
                if (!agent || agent.session?.id !== id || !agent.options || !agent.ctx || !agent.inbox || typeof agent.send !== 'function') {
                    throw new Error('Session controller did not resolve an Agent for this session');
                }
                stage = 'turn';
                try {
                    const result = await distillTurn(agent, signal);
                    signal.throwIfAborted();
                    body = result.body;
                    requestId = result.requestId;
                    provider = agent.options.provider;
                    model = agent.options.model;
                }
                catch (error) {
                    if (signal.aborted || !(error instanceof DistillTurnError) || !error.fallback || !this.llm || !this.readTranscript)
                        throw error;
                    exclusions = error.fallback;
                    mode = 'llm';
                }
            }
            if (mode === 'llm') {
                stage = 'llm/transcript';
                await validateOutputParent(directory, source.protectedHome);
                signal.throwIfAborted();
                const compressed = compressTranscript(await abortable(this.readTranscript(id, signal, exclusions), signal), exclusions);
                transcript = compressed.stats;
                signal.throwIfAborted();
                stage = 'llm';
                await validateOutputParent(directory, source.protectedHome);
                signal.throwIfAborted();
                const summary = await abortable(this.llm.summarize(compressed.text, signal), signal);
                signal.throwIfAborted();
                body = summary.body.trim();
                provider = summary.provider;
                model = summary.model;
                validateSummary(body);
            }
            stage = mode === 'llm' ? 'llm/write' : 'write';
            signal.throwIfAborted();
            // The answer may take minutes: do not reuse the earlier path check.
            await validateOutputParent(directory, source.protectedHome);
            signal.throwIfAborted();
            await mkdir(directory, { recursive: true, mode: 0o700 });
            await validateOutputParent(directory, source.protectedHome, true);
            const now = new Date().toISOString();
            const shortId = id.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 12) || createHash('sha256').update(id).digest('hex').slice(0, 12);
            const stem = `${now.slice(0, 10)}-${shortId}`;
            // An exclusive file keeps earlier results intact, including other Hosts.
            let file = join(directory, `${stem}-distill.md`);
            let handle;
            try {
                handle = await open(file, 'wx', 0o600);
            }
            catch (error) {
                if (error.code !== 'EEXIST')
                    throw error;
                file = join(directory, `${stem}-${randomUUID()}-distill.md`);
                handle = await open(file, 'wx', 0o600);
            }
            try {
                signal.throwIfAborted();
                await this.writeArtifact(handle, `# Session distillation\n\n- Session ID: ${JSON.stringify(id)}\n- Title: ${JSON.stringify(source.title)}\n- Session time: ${new Date(source.createdAt).toISOString()}\n- Generated at: ${now}\n- Mode: ${mode}\n- Source: ${mode === 'session' ? 'Source session question and answer' : 'Plugin LLM fallback (filtered transcript)'}\n- Provider: ${JSON.stringify(provider ?? 'unknown (host selected)')}\n- Model: ${JSON.stringify(model ?? 'unknown (host selected)')}\n- Transcript compression: ${transcript ? JSON.stringify(transcript) : 'not applicable (source session context)'}\n- Request ID: ${requestId ?? 'not applicable (llm)'}\n- Distillation type: session core\n\n${body}\n`, signal);
                signal.throwIfAborted();
                await handle.close();
                signal.throwIfAborted();
            }
            catch (error) {
                await handle.close().catch(() => { });
                await unlink(file).catch(() => { });
                throw error;
            }
            return { path: file, mode, provider, model, transcript, summary: body.slice(0, 240) };
        }
        catch (error) {
            throw new DistillError(stage, id, error, mode);
        }
        finally {
            clearTimeout(timer);
            this.stop.signal.removeEventListener('abort', stopping);
        }
    }
}
