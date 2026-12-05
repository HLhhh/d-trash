import assert from 'node:assert/strict'
import { lstat, mkdir, open, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { constants } from 'node:fs'
import { join } from 'node:path'
import { fixture } from './phase4-fixture.mjs'
import { NativeSystemTrash, requireSameDevice } from '../dist/adapters/os/system-trash.js'
import { acquireWriteLease } from '../dist/adapters/os/write-lease.js'

let passed = 0
async function test(name, run) {
  const f = await fixture()
  try { await run(f); passed++; console.log(`PASS: system-trash ${name}`) }
  finally { await f.dispose() }
}
const absent = path => assert.rejects(lstat(path), { code: 'ENOENT' })
// Compare every fixture entry and byte, including old generations and nested data.
async function payloadTree(path) {
  const entries = []
  for (const name of (await readdir(path)).sort()) {
    const child = join(path, name), info = await lstat(child)
    entries.push([name, info.isDirectory() ? await payloadTree(child) : (await readFile(child)).toString('hex')])
  }
  return entries
}
const deniedOpen = (code = 'EPERM') => async () => { throw Object.assign(Error(`injected open ${code}`), { code }) }
const legacy = async (f, { moved = true, deleting = false, logsDeleted = false } = {}) => {
  const source = f.directory('a'), identity = await lstat(source, { bigint: true })
  const staging = join(f.home, 'sessions.trash-purge-staging')
  await mkdir(staging, { recursive: true })
  const target = join(staging, 'a-legacy')
  if (moved) await rename(source, target)
  const intent = { source, target, dev: String(identity.dev), ino: String(identity.ino), deleting, logsDeleted }
  const table = (await f.trash.core.domain()).table('trash')
  await table.put('a', { ...table.get('a'), purge: intent })
  return { target, table }
}

await test('source-only intent retains complete log generations and emits current audit stages', async f => {
  await f.create()
  let receipt
  f.hooks.put = (_, record) => { if (record.purge) receipt = structuredClone(record.purge) }
  await f.trash.removeFromTrash('a')
  assert.ok(receipt, 'moving must persist its source-only intent before mutation')
  assert.deepEqual(Object.keys(receipt).sort(), ['dev', 'ino', 'moving', 'source'])
  assert.equal(receipt.moving, true)
  const [name] = await readdir(f.systemTrash)
  assert.equal(await readFile(join(f.systemTrash, name, 'session.v4.jsonl'), 'utf8'), 'SYNTHETIC TEST LOG ONLY\n')
  assert.equal(await readFile(join(f.systemTrash, name, 'session.v3.jsonl.zstd'), 'utf8'), 'SYNTHETIC OLDER GENERATION')
  await absent(f.directory('a')); await absent(f.cache('a'))
  assert.equal(f.medium.size, 0); assert.equal(f.members.size, 0); assert.equal(f.archived.size, 0)
  assert.equal(f.logs.filter(row => row.stage === 'moved-to-trash' && row.result === 'ok').length, 1)
  assert.equal(f.logs.some(row => ['renamed', 'logs-deleted', 'delete-staged'].includes(row.stage)), false)
})

await test('failed move preserves source and receipt, then retries through the full gate', async f => {
  await f.create()
  f.hooks.move = () => { throw new Error('injected trash failure') }
  await assert.rejects(f.trash.removeFromTrash('a'), /injected trash failure/)
  assert.equal(f.medium.get('a').purge.moving, true)
  assert.ok(f.archived.has('a')); assert.ok(f.members.has('a'))
  assert.equal(await readFile(f.log('a'), 'utf8'), 'SYNTHETIC TEST LOG ONLY\n')
  await f.trash.listTrash()
  await assert.rejects(f.trash.restoreSession('a'), /cannot be restored/)
  await assert.rejects(f.trash.trashSession('a'), /pending/)
  delete f.hooks.move
  await f.trash.removeFromTrash('a')
  assert.equal((await readdir(f.systemTrash)).length, 1)
})

for (const moved of [false, true]) await test(`restart after ${moved ? 'move before acknowledgement' : 'intent before move'} uses source presence`, async f => {
  await f.create()
  const original = f.trash.core.purger.systemTrash.move.bind(f.trash.core.purger.systemTrash)
  f.trash.core.purger.systemTrash.move = async (...args) => {
    if (moved) await original(...args)
    throw new Error('simulated process interruption')
  }
  await assert.rejects(f.trash.removeFromTrash('a'), /interruption/)
  assert.equal(f.logs.some(row => row.stage === 'moved-to-trash' && row.result === 'ok'), false)
  const restarted = await fixture(f.home)
  try {
    let moves = 0
    restarted.hooks.move = () => { moves++ }
    if (moved) restarted.hooks.stat = () => { throw new Error('stat unavailable after move') }
    assert.equal(await restarted.trash.removeFromTrash('a'), true)
    assert.equal(moves, moved ? 0 : 1)
    assert.equal((await readdir(f.systemTrash)).length, 1)
    assert.equal(restarted.medium.size, 0)
  } finally { await restarted.dispose(true) }
})

await test('source replacement after interrupted intent is retained for diagnosis', async f => {
  await f.create()
  f.hooks.move = () => { throw new Error('interruption') }
  await assert.rejects(f.trash.removeFromTrash('a'), /interruption/)
  await rename(f.directory('a'), join(f.home, 'original'))
  await mkdir(f.directory('a'))
  await writeFile(f.log('a'), 'REPLACEMENT')
  delete f.hooks.move
  await assert.rejects(f.trash.removeFromTrash('a'), /replaced/)
  assert.ok(f.medium.get('a').purge)
  assert.equal(await readFile(f.log('a'), 'utf8'), 'REPLACEMENT')
})

await test('adapter claiming success while source exists cannot clear records', async f => {
  await f.create()
  f.trash.core.purger.systemTrash.move = async (_, __, recheck) => { await recheck() }
  await assert.rejects(f.trash.removeFromTrash('a'), /did not remove the source/)
  assert.ok(f.medium.get('a').purge); assert.ok(f.archived.has('a')); assert.ok(f.members.has('a'))
})

for (const moved of [false, true]) await test(`legacy receipt ${moved ? 'in staging moves remaining directory' : 'not migrated rolls back and moves source'}`, async f => {
  await f.create()
  const { target } = await legacy(f, { moved })
  assert.equal(await f.trash.removeFromTrash('a'), true)
  await absent(target)
  assert.equal((await readdir(f.systemTrash)).length, 1)
})

await test('legacy moving receipt survives move-before-acknowledgement failure', async f => {
  await f.create()
  const { target } = await legacy(f)
  const original = f.trash.core.purger.systemTrash.move.bind(f.trash.core.purger.systemTrash)
  f.trash.core.purger.systemTrash.move = async (...args) => { await original(...args); throw new Error('lost acknowledgement') }
  assert.equal(await f.trash.removeFromTrash('a'), true)
  assert.ok(f.logs.some(row => row.stage === 'recovery' && row.result === 'failed'))
  await absent(target)
  assert.equal((await readdir(f.systemTrash)).length, 1)
})

await test('legacy completed-rm receipt cleans records without touching system trash', async f => {
  await f.create()
  const { target } = await legacy(f, { deleting: true, logsDeleted: true })
  await rm(target, { recursive: true }) // simulate a pre-5.2 completed deletion, temporary fixture only
  f.hooks.move = () => assert.fail('must not move absent legacy payload')
  assert.equal(await f.trash.removeFromTrash('a'), true)
})

await test('cross-volume refusal retains source and receipt; never copies', async f => {
  await f.create()
  f.hooks.move = async source => requireSameDevice(await lstat(source, { bigint: true }), { dev: -1n })
  await assert.rejects(f.trash.removeFromTrash('a'), /another volume/)
  assert.ok(f.medium.get('a').purge)
  assert.equal((await readdir(f.systemTrash)).length, 0)
  assert.equal(await readFile(f.log('a'), 'utf8'), 'SYNTHETIC TEST LOG ONLY\n')
})

await test('unsupported platform rejects without calling the mutation gate', async f => {
  await f.create()
  const native = new NativeSystemTrash('linux')
  await assert.rejects(native.move(f.directory('a'), await lstat(f.directory('a'), { bigint: true }),
    () => assert.fail('no native mutation on unsupported platform')), /unsupported on linux/)
})

await test('empty summarizes moved, failed and lock-busy queued items independently', async f => {
  for (const id of ['ok', 'fail', 'busy']) await f.create(id)
  const lock = await acquireWriteLease(f.directory('busy'))
  f.hooks.move = source => { if (source === f.directory('fail')) throw new Error('trash unavailable') }
  try { await assert.rejects(f.trash.emptyTrash(), /1 deleted, 1 failed, 1 queued/) }
  finally { await lock.release() }
  assert.equal(f.medium.has('ok'), false)
  assert.ok(f.medium.get('fail').purge)
  assert.ok(f.medium.get('busy').deferredAt)
  delete f.hooks.move
  assert.equal(await f.trash.emptyTrash(), 2)
  assert.equal((await readdir(f.systemTrash)).length, 3)
})

if (process.platform === 'darwin') await test('macOS native exclusive rename uses only injected temporary user home', async f => {
  await f.create()
  // Exercises renameatx_np dirfd ABI in a temporary .Trash, never the real ~/.Trash.
  const home = join(f.home, 'synthetic-user')
  await mkdir(home)
  let opened = 0
  f.trash.core.purger.systemTrash = new NativeSystemTrash('darwin', () => home, undefined, {
    openDirectory: async (path, flags) => { opened++; return open(path, flags) },
  })
  await f.trash.removeFromTrash('a')
  assert.equal(opened, 1)
  const [name] = await readdir(join(home, '.Trash'))
  assert.match(name, /^d-trash-/)
  assert.equal(await readFile(join(home, '.Trash', name, 'session.v4.jsonl'), 'utf8'), 'SYNTHETIC TEST LOG ONLY\n')
})
else console.log('SKIP: system-trash macOS native exclusive rename (requires macOS; Windows native moves are disabled)')
if (process.platform === 'darwin') {
  for (const code of ['EPERM', 'EACCES', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS']) await test(`macOS open ${code} falls back to native exclusive path rename with complete payload`, async f => {
    await f.create()
    const home = join(f.home, 'synthetic-user'), source = f.directory('a')
    await mkdir(home)
    await mkdir(join(source, 'nested'))
    await writeFile(join(source, 'nested', '中文 payload.bin'), Buffer.from([0, 1, 255, 10]))
    const before = await payloadTree(source), identity = await lstat(source, { bigint: true })
    let opened = 0
    f.trash.core.purger.systemTrash = new NativeSystemTrash('darwin', () => home, undefined, {
      async openDirectory(path, flags) {
        opened++
        assert.equal(path, join(home, '.Trash'))
        assert.equal(flags, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW)
        return deniedOpen(code)()
      },
    })
    assert.equal(await f.trash.removeFromTrash('a'), true)
    assert.equal(opened, 1)
    await absent(source)
    const names = await readdir(join(home, '.Trash'))
    assert.equal(names.length, 1); assert.match(names[0], /^d-trash-/)
    const target = join(home, '.Trash', names[0])
    assert.equal((await lstat(target, { bigint: true })).ino, identity.ino)
    assert.deepEqual(await payloadTree(target), before)
    assert.equal(f.medium.size, 0)
  })
  for (const replacement of ['symlink', 'directory']) await test(`macOS EPERM fallback rejects ${replacement} replacement before synchronous validation`, async f => {
    await f.create()
    const home = join(f.home, 'synthetic-user'), outside = join(f.home, 'outside')
    const trash = join(home, '.Trash'), held = join(home, 'original-trash')
    await mkdir(trash, { recursive: true }); await mkdir(outside)
    const source = f.directory('a'), identity = await lstat(source, { bigint: true }), before = await payloadTree(source)
    const native = new NativeSystemTrash('darwin', () => home, undefined, { openDirectory: deniedOpen() })
    let checked = 0
    await assert.rejects(native.move(source, identity, async () => {
      checked++
      await rename(trash, held)
      if (replacement === 'symlink') await symlink(outside, trash)
      else await mkdir(trash)
    }), /Unsafe system trash directory path|System trash identity changed/)
    assert.equal(checked, 1)
    assert.equal((await lstat(source, { bigint: true })).ino, identity.ino)
    assert.deepEqual(await payloadTree(source), before)
    for (const path of [outside, held, trash]) assert.deepEqual(await readdir(path), [])
  })
  await test('macOS fallback final-gate failure retains Host intent and full payload for retry', async f => {
    await f.create()
    const home = join(f.home, 'synthetic-user'); await mkdir(home)
    const source = f.directory('a'), before = await payloadTree(source)
    const native = new NativeSystemTrash('darwin', () => home, undefined, { openDirectory: deniedOpen() })
    f.trash.core.purger.systemTrash = { move: (source, identity, recheck) => native.move(source, identity, async () => {
      await recheck(); throw Error('fallback final gate failed')
    }) }
    await assert.rejects(f.trash.removeFromTrash('a'), /fallback final gate failed/)
    assert.ok(f.medium.get('a').purge.moving); assert.ok(f.archived.has('a')); assert.ok(f.members.has('a'))
    assert.deepEqual(await payloadTree(source), before)
    assert.deepEqual(await readdir(join(home, '.Trash')), [])
    f.trash.core.purger.systemTrash = native
    assert.equal(await f.trash.removeFromTrash('a'), true)
    await absent(source)
    const [name] = await readdir(join(home, '.Trash'))
    assert.deepEqual(await payloadTree(join(home, '.Trash', name)), before)
  })
  for (const fallback of [false, true]) {
    for (const nonempty of [false, true]) await test(`macOS ${fallback ? 'path fallback' : 'dirfd'} RENAME_EXCL preserves ${nonempty ? 'nonempty' : 'empty'} collision and source`, async f => {
      await f.create()
      const home = join(f.home, 'synthetic-user'), trash = join(home, '.Trash')
      const uuid = '00000000-0000-4000-8000-000000000000', target = join(trash, `d-trash-${uuid}`)
      await mkdir(target, { recursive: true })
      if (nonempty) await writeFile(join(target, 'existing'), 'KEEP EXISTING')
      const source = f.directory('a'), before = await payloadTree(source), collision = await payloadTree(target)
      const native = new NativeSystemTrash('darwin', () => home, undefined, {
        ...(fallback ? { openDirectory: deniedOpen() } : {}), randomUUID: () => uuid,
      })
      await assert.rejects(native.move(source, await lstat(source, { bigint: true }), async () => {}), /rename(at)?x_np errno/)
      assert.deepEqual(await payloadTree(source), before)
      assert.deepEqual(await payloadTree(target), collision)
    })
    await test(`macOS ${fallback ? 'path fallback' : 'dirfd'} cross-device gate retains complete source`, async f => {
      await f.create()
      const home = join(f.home, 'synthetic-user'); await mkdir(home)
      const source = f.directory('a'), before = await payloadTree(source), identity = await lstat(source, { bigint: true })
      const native = new NativeSystemTrash('darwin', () => home, undefined, {
        ...(fallback ? { openDirectory: deniedOpen() } : {}),
      })
      await assert.rejects(native.move(source, { ...identity, dev: -1n }, () => assert.fail('cross-device must precede mutation gate')), { code: 'EXDEV' })
      assert.deepEqual(await payloadTree(source), before)
      assert.deepEqual(await readdir(join(home, '.Trash')), [])
    })
  }
  await test('macOS unexpected open I/O failure refuses without fallback', async f => {
    await f.create()
    const home = join(f.home, 'synthetic-user'); await mkdir(home)
    const source = f.directory('a'), before = await payloadTree(source)
    const native = new NativeSystemTrash('darwin', () => home, undefined, { openDirectory: deniedOpen('EIO') })
    await assert.rejects(native.move(source, await lstat(source, { bigint: true }), () => assert.fail('no fallback on EIO')), { code: 'EIO' })
    assert.deepEqual(await payloadTree(source), before)
    assert.deepEqual(await readdir(join(home, '.Trash')), [])
  })
  for (const replacement of ['symlink', 'directory']) await test(`macOS dirfd survives destination parent replacement by ${replacement}`, async f => {
    await f.create()
    const home = join(f.home, 'synthetic-user'), outside = join(f.home, 'outside')
    const trash = join(home, '.Trash'), held = join(home, 'original-trash')
    await mkdir(trash, { recursive: true }); await mkdir(outside)
    const destination = await lstat(trash, { bigint: true })
    const source = f.directory('a'), identity = await lstat(source, { bigint: true })
    const native = new NativeSystemTrash('darwin', () => home)
    await native.move(source, identity, async () => {
      await rename(trash, held)
      if (replacement === 'symlink') await symlink(outside, trash)
      else await mkdir(trash)
    })
    await absent(source)
    assert.equal((await lstat(held, { bigint: true })).ino, destination.ino)
    assert.deepEqual(await readdir(outside), [])
    assert.deepEqual(await readdir(trash), [])
    const [name] = await readdir(held)
    assert.match(name, /^d-trash-/)
    const moved = join(held, name)
    assert.equal((await lstat(moved, { bigint: true })).ino, identity.ino)
    assert.equal(await readFile(join(moved, 'session.v4.jsonl'), 'utf8'), 'SYNTHETIC TEST LOG ONLY\n')
    assert.equal(await readFile(join(moved, 'session.v3.jsonl.zstd'), 'utf8'), 'SYNTHETIC OLDER GENERATION')
    assert.equal(await readFile(join(moved, 'session.lock'), 'utf8'), '')
  })
  await test('macOS failed final gate preserves payload and closes its pinned directory before retry', async f => {
    await f.create()
    const home = join(f.home, 'synthetic-user'); await mkdir(home)
    const source = f.directory('a'), identity = await lstat(source, { bigint: true })
    const native = new NativeSystemTrash('darwin', () => home)
    await assert.rejects(native.move(source, identity, async () => { throw Error('final gate failed') }), /final gate failed/)
    assert.equal(await readFile(f.log('a'), 'utf8'), 'SYNTHETIC TEST LOG ONLY\n')
    assert.deepEqual(await readdir(join(home, '.Trash')), [])
    await native.move(source, identity, async () => {})
    await absent(source)
  })
} else console.log('SKIP: system-trash macOS dirfd destination races and final-gate retry (requires macOS)')
console.log(`PASS: system-trash ${passed} scenarios; real system trash untouched`)
