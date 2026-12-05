// npm's exit code alone does not prove runtime resources are distributed.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
const root = fileURLToPath(new URL('../', import.meta.url))
export function validatePack(pack, manifest) {
  assert.equal(pack.name, manifest.name); assert.equal(pack.version, manifest.version)
  assert.equal(manifest.license, 'MIT')
  const files = new Set(pack.files.map(file => file.path))
  for (const path of ['package.json', 'dist/index.js', 'dist/index.d.ts', 'dist/client.js', 'dist/types.js', 'dist/typert.host.js', 'dist/typert.remote-client.js',
    'dist/core/trash-core.js', 'dist/core/ports.js', 'dist/core/types.js',
    'dist/adapters/dsh-host.js', 'dist/adapters/dsh-client.js', 'dist/adapters/os/fs-retry.js',
    'dist/adapters/client/client-store.js', 'dist/adapters/client/client-copy.js', 'dist/adapters/client/workspace-sync.js',
    'dist/core/purge.js', 'dist/adapters/os/system-trash.js', 'dist/adapters/os/write-lease.js', 'dist/core/operation-log.js', 'dist/core/distill.js', 'dist/core/distill-files.js', 'dist/adapters/client/distill-tasks.js', 'dist/core/distill-turn.js', 'dist/adapters/dsh-bridges.js', 'dist/core/distill-transcript.js',
    'scripts/e2e-real.mjs', 'scripts/e2e-real-worker.cjs', 'scripts/e2e-sandbox.cjs', 'scripts/client-harness.cjs', 'locale/en.json', 'locale/zh.json', 'cordis.patch.yml', 'icon.svg', 'PLAN.md', 'TESTPLAN.md', 'docs/DETAIL.md', 'README.md', 'README_zh.md', 'CHANGELOG.md', 'CHANGELOG_zh.md', 'LICENSE']) assert.ok(files.has(path), `Missing packed resource: ${path}`)
  assert.equal([...files].some(path => /(^|\/)(CODEX_[^/]*|node_modules)(\/|$)/.test(path)), false)
  for (const [key, value] of Object.entries(manifest.exports)) {
    if (key.includes('*')) continue
    for (const path of typeof value === 'string' ? [value] : Object.values(value)) assert.ok(files.has(path.replace(/^\.\//, '')), `Missing export: ${key} -> ${path}`)
  }
  return files.size
}
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const result = spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['pack', '--dry-run', '--json', '--cache', '/tmp/d-trash-audit-npm-cache'],
    { cwd: root, encoding: 'utf8', timeout: 60_000 })
  assert.equal(result.error, undefined); assert.equal(result.status, 0, result.stderr)
  const pack = JSON.parse(result.stdout)[0]
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url)))
  console.log(`PASS: pack ${validatePack(pack, manifest)} files; runtime resources and every concrete export present; version ${manifest.version}; local reports excluded`)
}
