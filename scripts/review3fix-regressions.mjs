import assert from 'node:assert/strict'
import { lstat, readFile, readdir } from 'node:fs/promises'
import { win32, join } from 'node:path'
import { NativeSystemTrash, hresultSucceeded } from '../dist/adapters/os/system-trash.js'
import { fixture } from './phase4-fixture.mjs'

let count = 0
async function test(name, job) { await job(); count++; console.log(`PASS: review3fix: ${name}`) }
const identity = { dev: 7n, ino: 11n, isDirectory: () => true }
function preflight(overrides = {}) {
  const calls = []
  const api = {
    volumePath(source) { calls.push(['volume', source]); return 'C:\\' },
    driveType(volume) { calls.push(['drive', volume]); return 3 },
    async inspectBin(path) { calls.push(['bin', path]); return { canonical: true, identity } },
    queryBin(volume) { calls.push(['query', volume]); return 0 },
    ...overrides,
  }
  const native = new NativeSystemTrash('win32', () => assert.fail('must not read real home'), async () => api)
  return { calls, native }
}
const noMutation = () => assert.fail('refusal must not reach the mutation gate')
const source = 'C:\\synthetic\\sessions\\project\\a'

await test('Windows SUCCEEDED includes all nonnegative LONGs and rejects signed/unsigned failures', async () => {
  for (const hr of [0, 1, 0x7fffffff]) assert.equal(hresultSucceeded(hr), true)
  for (const hr of [-1, -2147467259, 0x80004005, 0x80000000, 0xffffffff]) assert.equal(hresultSucceeded(hr), false)
  for (const hr of [0, 1, 0x7fffffff]) {
    const { native, calls } = preflight({ queryBin: () => hr })
    await assert.rejects(native.move(source, identity, noMutation), { code: 'ENOTSUP' })
    assert.equal(calls.filter(([kind]) => kind === 'bin').length, 2)
  }
  for (const hr of [-2147467259, 0x80004005]) {
    const { native, calls } = preflight({ queryBin: () => hr })
    await assert.rejects(native.move(source, identity, noMutation), /unavailable on the source volume/)
    assert.equal(calls.filter(([kind]) => kind === 'bin').length, 1)
  }
})
await test('Windows rejects aliases, UNC, wildcards, NUL and long paths before binding native APIs', async () => {
  const native = new NativeSystemTrash('win32', undefined, async () => assert.fail('path gate must run first'))
  for (const path of ['relative', '\\\\server\\share\\a', '\\\\?\\C:\\a', 'C:\\a*', 'C:\\a?', 'C:\\a\0b', `C:\\${'a'.repeat(257)}`]) {
    await assert.rejects(native.move(path, identity, noMutation), /local absolute Windows path below MAX_PATH/)
  }
})
await test('Windows retains local-volume, canonical-bin, device and mounted-alias gates', async () => {
  const variants = [
    [{ volumePath() { throw Error('volume unavailable') } }, /volume unavailable/],
    [{ driveType: () => 2 }, /fixed local volume/],
    [{ inspectBin: async () => ({ canonical: false, identity }) }, /unavailable/],
    [{ inspectBin: async () => ({ canonical: true, identity: { ...identity, isDirectory: () => false } }) }, /unavailable/],
    [{ inspectBin: async () => ({ canonical: true, identity: { ...identity, dev: 8n } }) }, /another volume/],
    [{ volumePath: () => 'C:\\mount\\' }, /Mounted-volume aliases/],
  ]
  for (const [overrides, expected] of variants) await assert.rejects(preflight(overrides).native.move(source, identity, noMutation), expected)
})
await test('Windows detects a bin replaced during read-only preflight; successful preflight still refuses', async () => {
  for (const change of [{ canonical: false, identity }, { canonical: true, identity: { ...identity, ino: 12n } },
    { canonical: true, identity: { ...identity, dev: 8n } }]) {
    let checks = 0
    const { native } = preflight({ inspectBin: async () => ++checks === 1 ? { canonical: true, identity } : change })
    await assert.rejects(native.move(source, identity, noMutation), /path changed|another volume/)
  }
  const { native, calls } = preflight()
  await assert.rejects(native.move(source, identity, noMutation), /disabled.*source retained/)
  assert.deepEqual(calls, [['volume', source], ['drive', 'C:\\'], ['bin', win32.join('C:\\', '$Recycle.Bin')],
    ['query', 'C:\\'], ['bin', win32.join('C:\\', '$Recycle.Bin')]])
})
await test('Windows refusal preserves Host intent, every payload, records and notifications on retry/empty', async () => {
  const f = await fixture()
  try {
    await f.create('a'); await f.create('b')
    const before = await lstat(f.directory('a'), { bigint: true })
    const entries = await readdir(f.directory('a'))
    const payload = await Promise.all(entries.map(name => readFile(join(f.directory('a'), name))))
    const { native } = preflight({ inspectBin: async () => ({ canonical: true, identity: before }) })
    // Inject only read-only Windows preflight; production Host, lease and refusal run.
    f.trash.core.purger.systemTrash = { move: (_, stats, recheck) => native.move(source, stats, recheck) }
    let removed = 0
    f.ctx.on('api-session/removed', () => { removed++ })
    for (let retry = 0; retry < 2; retry++) await assert.rejects(f.trash.removeFromTrash('a'), /disabled.*source retained/)
    await assert.rejects(f.trash.emptyTrash(), /0 deleted, 2 failed, 0 queued/)
    assert.deepEqual(await readdir(f.directory('a')), entries)
    assert.deepEqual(await Promise.all(entries.map(name => readFile(join(f.directory('a'), name)))), payload)
    assert.equal((await lstat(f.directory('a'), { bigint: true })).ino, before.ino)
    for (const id of ['a', 'b']) {
      assert.equal(f.medium.get(id).purge.moving, true)
      assert.ok(f.archived.has(id)); assert.ok(f.members.has(id))
    }
    const rows = await f.trash.listTrash()
    assert.ok(rows.every(([, record]) => record.purgePending))
    await assert.rejects(f.trash.restoreSession('a'), /cannot be restored/)
    await assert.rejects(f.trash.trashSession('a'), /pending/)
    assert.equal(removed, 0)
    assert.equal(f.logs.some(row => row.stage === 'moved-to-trash' && row.result === 'ok'), false)
    assert.deepEqual(await readdir(f.systemTrash), [])
  } finally { await f.dispose() }
})
await test('production trash source has no destructive binding, COM queue or fallback', async () => {
  const files = (await readdir(new URL('../src/', import.meta.url), { recursive: true })).filter(name => name.endsWith('.ts'))
  for (const file of files) assert.doesNotMatch(await readFile(new URL(`../src/${file}`, import.meta.url), 'utf8'),
    /\b(?:SHFileOperation[AW]?|DeleteFile[AW]?|RemoveDirectory[AW]?)\s*['"(]/)
  const adapter = await readFile(new URL('../src/adapters/os/system-trash.ts', import.meta.url), 'utf8')
  assert.doesNotMatch(adapter, /\b(?:rm|unlink|copyFile|cp)\s*\(|['"](?:CoCreateInstance|DeleteItem|PerformOperations)['"]/)
  assert.match(adapter, /__stdcall/); assert.match(adapter, /koffi\.sizeof\('void\*'\) === 4 \? koffi\.pack : koffi\.struct/)
})
console.log(`PASS: review3fix ${count} groups; Windows read-only seam, no COM or system trash mutation`)
