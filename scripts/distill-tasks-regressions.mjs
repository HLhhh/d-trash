import assert from 'node:assert/strict'
import { DistillTasks } from '../dist/adapters/client/distill-tasks.js'
const tick = () => new Promise(resolve => setImmediate(resolve))
const held = new Map(), moves = [], saved = [], failures = new Set(), distills = []
const store = new DistillTasks(id => { distills.push(id); return new Promise((resolve, reject) => held.set(id, { resolve, reject })) }, async id => {
  if (failures.has(id)) throw Error('archive failed after save')
  moves.push(id)
}, () => saved.push('refresh'))
let notifications = 0
const off = store.subscribe(() => notifications++)
assert.equal(store.start('a'), true)
assert.equal(store.start('a'), false)
assert.equal(store.start('a', true), false)
assert.equal(store.start('b'), true)
assert.equal(store.snapshot().find(x => x.sessionId === 'a').state, 'distilling')
held.get('b').reject(Error('Turn [summary]: no assistant text')); await tick()
assert.equal(store.snapshot().find(x => x.sessionId === 'b').state, 'failed'); assert.deepEqual(moves, [])
failures.add('b'); assert.equal(store.start('b', true), true); await tick()
assert.equal(store.snapshot().find(x => x.sessionId === 'b').direct, true)
failures.delete('b'); assert.equal(store.start('b'), true); await tick(); assert.deepEqual(moves, ['b'])
assert.equal(distills.filter(id => id === 'b').length, 1, 'retry of an explicitly chosen direct move stays direct')
const result = { path: '/synthetic/core-distill.md', mode: 'session', transcript: null, summary: 'Saved' }
failures.add('a'); held.get('a').resolve(result); await tick()
assert.equal(saved.length, 1); assert.equal(store.snapshot().find(x => x.sessionId === 'a').result.path, result.path)
failures.delete('a'); assert.equal(store.start('a'), true); await tick()
assert.deepEqual(moves, ['b', 'a']); assert.equal(saved.length, 1, 'archive retry must not distill or save twice')
assert.ok(notifications > 5)
assert.equal(store.start('a'), true)
assert.equal(distills.filter(id => id === 'a').length, 2, 'a fresh request after completion must generate again')
assert.equal(store.snapshot().find(x => x.sessionId === 'a').state, 'distilling')
held.get('a').resolve({ ...result, path: '/synthetic/new-core-distill.md' }); await tick()
assert.equal(saved.length, 2); assert.deepEqual(moves, ['b', 'a', 'a'])
off(); store.start('unloaded'); const before = notifications
store.dispose(); held.get('unloaded').resolve(result); await tick()
assert.equal(notifications, before); assert.deepEqual(moves, ['b', 'a', 'a']); assert.equal(saved.length, 2)
assert.equal(store.start('after-unload'), false)
console.log('PASS: background tasks: duplicate/cross-session, failures/direct choice, saved-file retry, subscriptions and unload stop late auto-trash')
