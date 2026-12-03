import { constants } from 'node:fs';
import { lstat, mkdir, open, readdir, realpath } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { validateOutputParent } from './distill.js';
/** A directory catalog, never an authority for file existence or safe paths. */
export class DistillFilesCatalog {
    home;
    configured;
    discover;
    warning;
    directories = new Map();
    constructor(home, configured, discover, warning) {
        this.home = home;
        this.configured = configured;
        this.discover = discover;
        this.warning = warning;
    }
    async registry(create) {
        const home = await this.home();
        if (await realpath(home) !== home || !(await lstat(home)).isDirectory())
            throw new Error('Unsafe distill catalog home');
        const logs = join(home, 'logs');
        if (create)
            await mkdir(logs, { recursive: true, mode: 0o700 });
        if (await realpath(logs) !== logs || !(await lstat(logs)).isDirectory())
            throw new Error('Unsafe distill catalog directory');
        const path = join(logs, 'trash-distill-directories.jsonl');
        const handle = await open(path, (create ? constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND : constants.O_RDONLY)
            | (process.platform === 'win32' ? 0 : constants.O_NOFOLLOW | constants.O_NONBLOCK), 0o600);
        try {
            if (!(await handle.stat()).isFile() || await realpath(path) !== path)
                throw new Error('Unsafe distill catalog file');
            return { handle, home };
        }
        catch (error) {
            await handle.close();
            throw error;
        }
    }
    async remember(directory, protectedHome) {
        this.directories.set(directory, protectedHome);
        try {
            await validateOutputParent(directory, protectedHome, true);
            const { handle } = await this.registry(true);
            try {
                await handle.writeFile(JSON.stringify({ directory }) + '\n');
            }
            finally {
                await handle.close();
            }
        }
        catch (error) {
            try {
                this.warning(error);
            }
            catch { /* warning is best effort */ }
        } // A saved artifact remains a success.
    }
    async list() {
        const warnings = [];
        const directories = new Map(this.directories);
        let home;
        try {
            const registry = await this.registry(false);
            home = registry.home;
            try {
                for (const line of (await registry.handle.readFile('utf8')).split('\n').filter(Boolean)) {
                    try {
                        const record = JSON.parse(line);
                        if (!record || typeof record !== 'object' || !('directory' in record) || typeof record.directory !== 'string' || !isAbsolute(record.directory))
                            throw new Error('Invalid catalog record');
                        directories.set(resolve(record.directory), home);
                    }
                    catch {
                        warnings.push('Invalid distill directory catalog record');
                    }
                }
            }
            finally {
                await registry.handle.close();
            }
        }
        catch (error) {
            if (error.code !== 'ENOENT')
                warnings.push('Could not read distill directory catalog');
        }
        try {
            home ??= await this.home();
        }
        catch { /* each discovered directory has its validated home */ }
        if (home)
            directories.set(join(dirname(home), 'd-trash-distill'), home);
        if (this.configured) {
            if (!isAbsolute(this.configured))
                warnings.push('distillDir must be an absolute path');
            else if (home)
                directories.set(resolve(this.configured), home);
            else
                warnings.push('Cannot validate distillDir without a stat-derived home');
        }
        try {
            for (const entry of await this.discover())
                directories.set(entry.directory, entry.protectedHome);
        }
        catch {
            warnings.push('Could not discover all session output directories');
        }
        const files = [];
        for (const [directory, protectedHome] of directories) {
            try {
                await validateOutputParent(directory, protectedHome, true);
                for (const entry of await readdir(directory, { withFileTypes: true })) {
                    if (!entry.isFile() || !entry.name.endsWith('-distill.md'))
                        continue;
                    const path = join(directory, entry.name);
                    let handle;
                    try {
                        handle = await open(path, constants.O_RDONLY | (process.platform === 'win32' ? 0 : constants.O_NOFOLLOW | constants.O_NONBLOCK));
                        if (!(await handle.stat()).isFile() || await realpath(path) !== path)
                            throw new Error('Not a canonical regular artifact');
                        // Stop at the header boundary; never return Markdown body text.
                        const stream = handle.createReadStream({ autoClose: false });
                        const lines = createInterface({ input: stream, crlfDelay: Infinity });
                        const fields = new Map();
                        let first = true, headerComplete = false;
                        try {
                            for await (const line of lines) {
                                if (first) {
                                    first = false;
                                    if (line !== '# Session distillation')
                                        break;
                                }
                                if (line === '- Distillation type: session core') {
                                    headerComplete = true;
                                    break;
                                }
                                for (const name of ['Session ID', 'Mode', 'Generated at', 'Transcript compression']) {
                                    if (line.startsWith(`- ${name}: `))
                                        fields.set(name, line.slice(name.length + 4));
                                }
                            }
                        }
                        finally {
                            lines.close();
                            stream.destroy();
                        }
                        if (!headerComplete)
                            continue;
                        const field = (name) => fields.get(name);
                        const mode = field('Mode'), generatedAt = field('Generated at');
                        if ((mode !== 'session' && mode !== 'llm') || !generatedAt || !Number.isFinite(Date.parse(generatedAt)))
                            continue;
                        const sessionId = JSON.parse(field('Session ID') ?? 'null');
                        if (typeof sessionId !== 'string')
                            continue;
                        let transcript = null;
                        if (mode === 'llm') {
                            const value = JSON.parse(field('Transcript compression') ?? 'null');
                            if (!value || typeof value !== 'object' || !['originalMessages', 'textMessages', 'retainedMessages', 'omittedOldest', 'truncatedMessages', 'inputChars'].every(key => key in value && Number.isSafeInteger(value[key]) && Number(value[key]) >= 0) || !('truncated' in value) || typeof value.truncated !== 'boolean')
                                throw new Error('Invalid artifact statistics');
                            transcript = value;
                        }
                        files.push({ path, name: basename(path), generatedAt, sessionId, mode, transcript });
                    }
                    catch {
                        warnings.push(`Could not read artifact metadata: ${path}`);
                    }
                    finally {
                        await handle?.close();
                    }
                }
            }
            catch (error) {
                if (error.code !== 'ENOENT')
                    warnings.push(`Could not scan distill directory: ${directory}`);
            }
        }
        return { files: files.sort((a, b) => b.generatedAt.localeCompare(a.generatedAt) || a.path.localeCompare(b.path)), warnings };
    }
}
