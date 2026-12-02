// Traceability regressions. Native operations only use phase4-fixture temporary homes.
import assert from 'node:assert/strict'
import { lstat, mkdir, open, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fixture } from './phase4-fixture.mjs'
import { NativeSystemTrash } from '../dist/system-trash.js'
import { Config } from '../dist/index.js'
import { trashStore } from '../dist/client-store.js'
import { copy } from '../dist/client-copy.js'
import { sessionReader } from '../dist/distill-host.js'
import { validatePack } from './audit-pack.mjs'
import { readFileSync } from 'node:fs'
import { SessionDistiller } from '../dist/distill.js'

let count = 0
async function test(id, run) {
  if (process.env.TRASH_AUDIT_CASE && process.env.TRASH_AUDIT_CASE !== id) return
  if (await run() === false) return; count++; console.log(`PASS: audit ${id}`)
}
await test('marker-races', async () => {
  for (const point of ['before-put', 'during-put']) {
    const f = await fixture()
    try {
      const registry = f.ctx.get('workspaceRegistry')
      let puts = 0
      if (point === 'before-put') {
        const archive = registry.archiveSession.bind(registry)
        registry.archiveSession = async (...args) => { await archive(...args); f.archived.delete('a') }
        f.hooks.put = () => { puts++ }
      } else f.hooks.put = () => f.archived.delete('a')
      await assert.rejects(f.trash.trashSession('a'), /was unarchived/)
      if (point === 'before-put') assert.equal(puts, 0, 'pre-put unarchive must not write any marker')
      assert.equal(f.archived.has('a'), false)
      assert.equal(f.medium.has('a'), false, 'compensation must commit before rejection, without list reconciliation')
    } finally { await f.dispose() }
  }
})
await test('store-reads', async () => {
  const held = () => { let resolve; const promise = new Promise(done => { resolve = done }); return { promise, resolve } }
  trashStore.clear()
  const older = held(), newer = held()
  const first = trashStore.refresh(() => older.promise, () => true)
  const second = trashStore.refresh(() => newer.promise, () => true)
  newer.resolve([['newer', { trashedAt: 2 }]]); await second
  older.resolve([['older', { trashedAt: 1 }]]); await first
  assert.deepEqual(trashStore.getSnapshot().map(([id]) => id), ['newer'], 'request token rejects older read even without intervening writes')
  await trashStore.refresh(async () => [['unmounted', { trashedAt: 3 }]], () => false)
  assert.deepEqual(trashStore.getSnapshot().map(([id]) => id), ['newer'], 'unmounted owner cannot install a baseline')
  const baseline = held()
  const reading = trashStore.refresh(() => baseline.promise, () => true)
  trashStore.upsert('accepted-write', { trashedAt: 4 })
  baseline.resolve([]); await reading
  assert.deepEqual(trashStore.getSnapshot().map(([id]) => id), ['accepted-write'], 'accepted changes replay on a late baseline')
  trashStore.clear()
})
await test('pack-assertions', async () => {
  // Positive input is the actual npm inventory captured by the separate pack gate.
  if (!process.env.TRASH_PACK_INVENTORY) { console.log('SKIP: pack inventory negative controls need TRASH_PACK_INVENTORY'); return false }
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url)))
  const pack = JSON.parse(readFileSync(process.env.TRASH_PACK_INVENTORY))[0]
  assert.ok(validatePack(pack, manifest) > 0)
  for (const path of ['dist/index.js', 'dist/client.js', 'locale/zh.json']) {
    assert.throws(() => validatePack({ ...pack, files: pack.files.filter(file => file.path !== path) }, manifest), /Missing packed resource/)
  }
  assert.throws(() => validatePack({ ...pack, files: [...pack.files, { path: 'CODEX_PRIVATE.md' }] }, manifest))
})
await test('documentation', async () => {
  const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')
  assert.doesNotMatch(read('PLAN.md').split('## 第 0 期')[0], /清空物理删除本地会话日志，不可恢复/)
  const headings = path => read(path).split('\n').filter(line => /^##(?:#)? /.test(line))
  assert.deepEqual(headings('CHANGELOG.md'), headings('CHANGELOG_zh.md'))
  assert.match(read('README.md'), /\(\.\/README_zh\.md\)/)
  assert.match(read('README_zh.md'), /\(\.\/README\.md\)/)
  const manifest = JSON.parse(read('package.json')), lock = JSON.parse(read('package-lock.json'))
  const version = manifest.version
  assert.match(read('PLAN.md'), new RegExp('版本 `' + version.replaceAll('.', '\\.') + '`；插件 id'))
  assert.match(read('docs/DETAIL.md'), new RegExp('公开包身份为 `d-trash@' + version.replaceAll('.', '\\.') + '`'))
  assert.equal(lock.version, version); assert.equal(lock.packages[''].version, version)
  assert.equal(manifest.license, 'MIT'); assert.match(read('LICENSE'), /MIT License/)
})
await test('distill-audit-privacy', async () => {
  const f = await fixture()
  try {
    await f.create()
    const secret = 'SYNTHETIC_MODEL_CREDENTIAL_AND_TRANSCRIPT'
    const error = Error(secret)
    f.trash.distiller.read = async id => ({ id, title: 'Synthetic', createdAt: 1, cwd: f.home })
    f.trash.distiller.resolveAgent = async id => ({ agent: { session: { id }, options: {}, runMaintenance() {} } })
    f.trash.distiller.compaction = { async compactNow() { throw error } }
    await assert.rejects(f.trash.distillSession('a'), failure => failure.stage === 'compaction' && failure.cause === error)
    const audit = readFileSync(join(f.home, 'logs', 'trash.log'), 'utf8')
    assert.doesNotMatch(audit, new RegExp(secret), 'untrusted provider errors must not serialize transcript/credentials into audit')
    assert.match(audit, /Distill \[compaction\]/)
    assert.ok(f.medium.has('a')); assert.ok(f.archived.has('a')); assert.ok(f.members.has('a'))
  } finally { await f.dispose() }
})
await test('config', async () => {
  assert.equal(Config({}).distillDir, '')
  assert.equal(Config({ distillDir: '/synthetic/export' }).distillDir, '/synthetic/export')
  for (const distillDir of [1, true, {}, []]) assert.throws(() => Config({ distillDir }), /expected string/)
  assert.deepEqual(Object.keys(copy.en).sort(), Object.keys(copy.zh).sort())
  for (const key of Object.keys(copy.en)) {
    assert.ok(copy.en[key].trim(), key); assert.ok(copy.zh[key].trim(), key)
    const placeholders = value => [...value.matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort()
    assert.deepEqual(placeholders(copy.en[key]), placeholders(copy.zh[key]), key)
  }
})
await test('mac-handles', async () => {
  if (process.platform !== 'darwin') { console.log('SKIP: audit native macOS directory handles (requires macOS)'); return false }
  for (const mode of ['success', 'recheck', 'fstat', 'identity', 'type', 'device', 'collision']) {
    const f = await fixture()
    let held
    try {
      await f.create()
      const home = join(f.home, 'user'); await mkdir(home)
      const uuid = '00000000-0000-4000-8000-000000000000'
      if (mode === 'collision') await mkdir(join(home, '.Trash', `d-trash-${uuid}`), { recursive: true })
      let closes = 0, checks = 0
      const native = new NativeSystemTrash('darwin', () => home, undefined, {
        randomUUID: () => uuid,
        async openDirectory(path, flags) {
          held = await open(path, flags)
          return { fd: held.fd,
            async stat(options) {
              if (mode === 'fstat') throw Error('injected fstat EIO')
              const identity = await held.stat(options)
              if (mode === 'identity') return { ...identity, ino: identity.ino + 1n, isDirectory: () => true }
              if (mode === 'type') return { ...identity, isDirectory: () => false }
              if (mode === 'device') return { ...identity, dev: identity.dev + 1n, isDirectory: () => true }
              return identity
            },
            async close() { closes++; await held.close() },
          }
        },
      })
      const task = native.move(f.directory('a'), await lstat(f.directory('a'), { bigint: true }), async () => {
        checks++; if (mode === 'recheck') throw Error('injected recheck')
      })
      if (mode === 'success') await task
      else await assert.rejects(task, /injected|identity changed|renameatx_np/)
      assert.equal(closes, 1, `${mode}: finally closes exactly once`)
      await assert.rejects(held.stat(), { code: 'EBADF' }, `${mode}: underlying real fd is closed`)
      assert.equal(checks, ['fstat', 'identity', 'type', 'device'].includes(mode) ? 0 : 1)
      const names = await readdir(join(home, '.Trash'))
      if (mode === 'success') { assert.equal(names.length, 1); await assert.rejects(lstat(f.directory('a')), { code: 'ENOENT' }) }
      else {
        assert.ok((await lstat(f.directory('a'))).isDirectory())
        assert.deepEqual(names, mode === 'collision' ? [`d-trash-${uuid}`] : [], 'failed fstat must not fall back to path rename')
      }
    } finally { await held?.close(); await f.dispose() }
  }
})
await test('legacy-evidence', async () => {
  const f = await fixture()
  try {
    await f.create()
    const source = f.directory('a'), identity = await lstat(source, { bigint: true })
    const staging = join(f.home, 'sessions.trash-purge-staging'); await mkdir(staging)
    const target = join(staging, 'a-legacy'), retained = join(f.home, 'retained-source')
    await rename(source, retained)
    const table = (await f.trash.domain()).table('trash')
    const intent = { source, target, dev: String(identity.dev), ino: String(identity.ino), deleting: false, logsDeleted: false }
    await table.put('a', { trashedAt: 1, purge: intent })
    let removed = 0; f.ctx.on('api-session/removed', () => removed++)
    await assert.rejects(f.trash.removeFromTrash('a'), /no move\/deletion evidence/)
    assert.deepEqual(f.medium.get('a').purge, intent)
    assert.ok(f.archived.has('a')); assert.ok(f.members.has('a')); assert.equal(removed, 0)
    await table.put('a', { trashedAt: 1, purge: { ...intent, deleting: true } })
    assert.equal(await f.trash.removeFromTrash('a'), true)
    assert.equal(removed, 1); assert.deepEqual(await readdir(f.systemTrash), [])
    assert.ok((await lstat(retained)).isDirectory())
  } finally { await f.dispose() }
})
await test('metadata-lifecycle', async () => {
  for (const mode of ['open', 'read', 'home', 'close', 'abort']) {
    const controller = new AbortController(); let closes = 0
    const error = Error(`injected ${mode}`)
    const reader = sessionReader(() => ({ async open() {
      if (mode === 'open') throw error
      return { header: { createdAt: 1, cwd: '/synthetic' },
        async read() { if (mode === 'read') throw error; if (mode === 'abort') controller.abort(error); return { events: [] } },
        async close() { closes++; if (mode === 'close') throw error },
      }
    } }), async () => { if (mode === 'home') throw error; return '/synthetic-home' })
    await assert.rejects(reader('a', controller.signal), value => value === error)
    assert.equal(closes, mode === 'open' ? 0 : 1)
  }
})
await test('late-resolve', async () => {
  const f = await fixture(); let finish, resolveStarted
  const entered = new Promise(resolve => { resolveStarted = resolve })
  const waiting = new Promise(resolve => { finish = resolve })
  const out = join(f.home, 'export-outside-persistence')
  let compactions = 0, deadline
  const distiller = new SessionDistiller(async id => ({ id, title: id, createdAt: 1, cwd: out }),
    () => { resolveStarted(); return waiting }, { async compactNow() { compactions++; return { summary: [{ type: 'text', text: 'late' }] } } })
  try {
    const job = distiller.run('a'); const rejected = assert.rejects(Promise.race([job, new Promise(resolve => { deadline = setTimeout(() => resolve('still pending'), 500) })]), /unloading/)
    await entered; distiller.dispose(); await rejected
    finish({ agent: { session: { id: 'a' }, options: {}, runMaintenance() { assert.fail('no maintenance after cancellation') } } })
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(compactions, 0); await assert.rejects(lstat(out), { code: 'ENOENT' })
  } finally { clearTimeout(deadline); distiller.dispose(); finish?.({ error: Error('cancelled') }); await f.dispose() }
})
await test('artifact-close', async () => {
  const f = await fixture()
  const cwd = join(f.home, 'synthetic-work')
  const distiller = new SessionDistiller(async id => ({ id, title: id, createdAt: 1, cwd }),
    async id => ({ agent: { session: { id }, options: {}, runMaintenance() {} } }),
    { async compactNow() { return { summary: [{ type: 'text', text: 'actual run text' }] } } }, '', undefined,
    async (handle, content) => {
      await handle.writeFile(content)
      const close = handle.close.bind(handle); let first = true
      handle.close = async () => { await close(); if (first) { first = false; throw Error('injected artifact close failure') } }
    })
  try {
    await assert.rejects(distiller.run('a'), /Distill \[write\].*artifact close failure/)
    assert.deepEqual(await readdir(join(cwd, 'd-trash-distill')), [])
    assert.equal(f.medium.size, 0); assert.equal(f.archived.size, 0)
  } finally { distiller.dispose(); await f.dispose() }
})

console.log(`PASS: audit ${count} traceability groups; temporary homes only`)
