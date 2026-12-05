// Opt-in destructive mutations are confined to a disposable copy, never checkout/dist.
import assert from 'node:assert/strict'
import { cpSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
const root = fileURLToPath(new URL('../', import.meta.url))
const temporary = realpathSync(mkdtempSync(join(tmpdir(), 'trash-audit-mutations-')))
const cases = [
  ['M01', 'index', 'if (!registry.archivedSessionIds.includes(sessionId)) {', 'if (false) {', 'audit', 'marker-races', 0],
  ['M02', 'index', 'if (!registry.archivedSessionIds.includes(sessionId)) {', 'if (false) {', 'audit', 'marker-races', 1],
  ['M03', 'index', '!record.purge && !archived.has(id)', '!record.purge && false', 'host'],
  ['M04', 'index', '!wasArchived && table.get(sessionId) === undefined', 'false', 'host'],
  ['M05', 'index', 'if (record !== undefined && registry.archivedSessionIds.includes(sessionId))', 'if (record !== undefined)', 'host'],
  ['M06', 'index', 'Promise.all([this.boundary, this.sessions.get(sessionId)])', 'Promise.all([this.boundary])', 'host'],
  ['M07', 'index', "await table.delete(sessionId);\n                await this.report(sessionId, stage, 'ok');", "await this.report(sessionId, stage, 'ok');", 'reappear'],
  ['M08', 'index', 'await this.notifyRemoved(sessionId);', '', 'reappear'],
  ['M09', 'index', "await this.report(sessionId, 'removed', 'warning', error);", 'throw error;', 'reappear'],
  ['M10', 'index', "throw new DeferredError(`Queued for deletion after DSH restart: ${failure.message}`, failure);", 'throw failure;', 'deferred'],
  ['M11', 'index', 'await table.put(sessionId, original);\n                    return;', 'await table.put(sessionId, original);\n                    await registry.unarchiveSession(sessionId); return;', 'deferred'],
  ['M12', 'purge', 'await this.assertAbsent(before.source);', '', 'system-trash'],
  ['M13', 'purge', "if (!intent.moving && !intent.deleting && !intent.logsDeleted)", 'if (false)', 'audit', 'legacy-evidence'],
  ['M14', 'purge', 'snapshot === undefined', '!snapshot || true', 'ghost'],
  ['M15', 'purge', 'await save(intent);', '', 'system-trash'],
  ['M16', 'system-trash', 'await handle.close();', '', 'audit', 'mac-handles'],
  ['M17', 'system-trash', 'requireDirectoryIdentity(held, destination);', '', 'audit', 'mac-handles'],
  ['M18', 'system-trash', "if (this.platform !== 'darwin' && this.platform !== 'win32')", 'if (false)', 'system-trash'],
  ['M19', 'operation-log', 'export const MAX_BYTES = 4 * 1024 * 1024;', 'export const MAX_BYTES = 5 * 1024 * 1024;', 'operation-log'],
  ['M20', 'operation-log', 'export const KEEP = 3;', 'export const KEEP = 2;', 'operation-log'],
  ['M21', 'operation-log', "catch (error) {\n            this.degrade(record, error);\n        }", 'catch (error) { throw error; }', 'operation-log'],
  ['M22', 'distill-host', 'await handle.close();', '', 'audit', 'metadata-lifecycle', 1],
  ['M23', 'distill-turn', "block.type === 'text'", 'true', 'distill'],
  ['M24', 'distill', "await unlink(file).catch(() => { });", '', 'distill'],
  ['M25', 'distill', "open(file, 'wx', 0o600)", "open(file, 'w', 0o600)", 'distill'],
  ['M26', 'client-store', 'if (this.isCurrent(ticket))', 'if (true)', 'smoke'],
  ['M27', 'client-store', 'if (token !== this.request || !current())', 'if (false)', 'audit', 'store-reads'],
  ['M28', 'client', 'clipboard.writeText(sessionId)', 'clipboard.writeText(sessionId.slice(-12))', 'smoke'],
  ['M29', 'client', 'window.clearTimeout(timer.current);', '', 'smoke'],
  ['M31', 'distill', 'await handle.close();', '', 'audit', 'artifact-close'],
  ['M32', 'distill', "this.stop.abort(new Error('Trash Host is unloading'));", '', 'audit', 'late-resolve'],
  ['M33', 'client', 'setPhase("choose");', 'setResult(null); setPhase("choose");', 'smoke', undefined, 1],
  ['M34', 'client-copy', 'export const copy = { en: en.trash, zh: zh.trash };', 'export const copy = { en: en.trash, zh: { ...zh.trash, unexpectedKey: "extra" } };', 'audit', 'config'],
  ['M35', 'audit-pack', 'assert.equal(pack.name,', 'return pack.files.length; assert.equal(pack.name,', 'audit', 'pack-assertions'],
  ['M36', 'plan', '版本 `0.3.2`；插件 id', '版本 `0.2.0`；插件 id', 'audit', 'documentation'],
  ['M37', 'detail', '公开包身份为 `d-trash@0.3.2`', '公开包身份为 `d-trash@0.2.0`', 'audit', 'documentation'],
  ['M38', 'changelog-zh', '### Fixed', '### 修复', 'audit', 'documentation'],
  ['M39', 'index', "`Distill [${failure.stage}] (${sessionId})${failure.mode ? ` [mode=${failure.mode}]` : ''}: request failed; details returned to caller`", 'failure', 'audit', 'distill-audit-privacy'],
  ['M40', 'distill-host', 'handle.header, handle.inheritedEventCount', 'handle.header', 'distill'],
  ['M41', 'distill-turn', 'event.seq < boundary', 'false', 'distill'],
  ['M42', 'distill-turn', "data.turn === turn && event.type === 'assistant/message'", "event.type === 'assistant/message'", 'distill'],
  ['M30', 'dsh-host', "Schema.string().default('')", "Schema.any().default('')", 'audit', 'config'],
]
assert.ok(process.env.TRASH_PACK_INVENTORY, 'First capture npm pack --dry-run --json into TRASH_PACK_INVENTORY')
const implementationPaths = {
  index: 'core/trash-core', purge: 'core/purge',
  'system-trash': 'adapters/os/system-trash', 'operation-log': 'core/operation-log',
  'distill-host': 'adapters/dsh-bridges', distill: 'core/distill',
  'distill-turn': 'core/distill-turn', 'client-store': 'adapters/client/client-store',
  'client-copy': 'adapters/client/client-copy', 'dsh-host': 'adapters/dsh-host',
}
const target = name => join(temporary, ({ plan: 'PLAN.md', detail: 'docs/DETAIL.md', 'changelog-zh': 'CHANGELOG_zh.md', 'audit-pack': 'scripts/audit-pack.mjs' })[name] ?? `dist/${implementationPaths[name] ?? name}.js`)
const evidence = []
try {
  for (const file of ['src', 'dist', 'scripts', 'locale', 'docs', 'package.json', 'package-lock.json', 'tsconfig.json', 'PLAN.md', 'TESTPLAN.md', 'AGENTS.md', 'README.md', 'README_zh.md', 'CHANGELOG.md', 'CHANGELOG_zh.md', 'LICENSE']) cpSync(join(root, file), join(temporary, file), { recursive: true })
  symlinkSync(join(root, 'node_modules'), join(temporary, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir')
  // Restore all dist bytes before each mutant; source/checkout never changes.
  const snapshots = new Map(['dsh-host','index','purge','system-trash','operation-log','distill-host','distill','distill-turn','client-store','client-copy','client','audit-pack','plan','detail','changelog-zh'].map(name => [name, readFileSync(target(name), 'utf8')]))
  if (!process.env.TRASH_MUTANT) {
    const baseline = spawnSync(process.execPath, ['scripts/smoke.mjs'], { cwd: temporary, encoding: 'utf8', timeout: 60000,
      env: process.env, maxBuffer: 4 * 1024 * 1024 })
    assert.equal(baseline.error, undefined)
    assert.equal(baseline.status, 0, 'Unmutated baseline must pass first: ' + baseline.stdout + baseline.stderr)
    console.log('PASS: unmutated disposable-copy baseline')
  }
  for (const [id, file, from, to, suite, filter, occurrence = 0] of cases) {
    if (process.env.TRASH_MUTANT && process.env.TRASH_MUTANT !== id) continue
    for (const [name, content] of snapshots) writeFileSync(target(name), content)
    const original = snapshots.get(file)
    let at = -1
    for (let n = 0; n <= occurrence; n++) at = original.indexOf(from, at + 1)
    assert.ok(at >= 0, `${id}: exact mutation anchor missing; do not count this as a killed mutant`)
    writeFileSync(target(file), original.slice(0, at) + to + original.slice(at + from.length))
    // Client-store is inlined into classic client.js: mutate its matching bundle text too.
    if (file === 'client-store') {
      const bundle = snapshots.get('client')
      assert.ok(bundle.includes(from), `${id}: bundled anchor missing`)
      writeFileSync(join(temporary, 'dist/client.js'), bundle.replace(from, to))
    }
    const script = suite === 'smoke' ? 'smoke' : suite === 'audit' ? 'audit-regressions' : `${suite}-regressions`
    const entry = `./scripts/${script}.mjs`
    const command = `import assert from 'node:assert/strict'; try { await import(${JSON.stringify(entry)}) } catch (error) { if (error instanceof SyntaxError || /ERR_MODULE|MODULE_NOT_FOUND/.test(error.code ?? '')) throw error; assert.fail('Suite must fulfill its behavioral contract: ' + error.stack) }`
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', command], { cwd: temporary, encoding: 'utf8', timeout: 60000,
      env: { ...process.env, TRASH_AUDIT_CASE: filter ?? '' }, maxBuffer: 4 * 1024 * 1024 })
    const output = result.stdout + result.stderr
    const killed = result.status !== 0 && /AssertionError/.test(output) && !result.error && !/Timed out:|timed out|ERR_MODULE_NOT_FOUND|Cannot find module/.test(output)
    const row = { id, suite: script, filter: filter ?? null, exit: result.status, killed,
      assertion: output.match(/AssertionError[^\n]*(?:\n[^\n]*){0,3}/)?.[0] ?? output.slice(-800) }
    evidence.push(row); console.log(JSON.stringify(row))
    assert.ok(killed, `${id}: survivor or infrastructure failure; inspect actual result`)
  }
  const result = { platform: process.platform, node: process.versions.node, scope: 'disposable copy; actual assertion failures only', mutants: evidence }
  if (process.env.TRASH_MUTATION_REPORT) writeFileSync(process.env.TRASH_MUTATION_REPORT, JSON.stringify(result, null, 2) + '\n')
  console.log(`PASS: ${evidence.length} mutants killed by assertions; checkout untouched`)
} finally { rmSync(temporary, { recursive: true, force: true }) }
