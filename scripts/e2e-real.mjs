// Parent stays plain Node; installed Electron owns ASAR-aware application boot.
import { existsSync, lstatSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const args = process.argv.slice(2)
const reportIndex = args.indexOf('--report')
let reportPath = resolve(reportIndex < 0 ? join(tmpdir(), 'd-trash-e2e-result.json') : args[reportIndex + 1] || '')
const executable = process.env.DSH_NODE_EXECUTABLE || '/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness'
const install = process.env.DSH_INSTALL_DIR || '/Applications/DeepSeek Harness.app/Contents/Resources/app.asar/dsh'
const profile = process.env.DSH_PROFILE_DIR || join(homedir(), '.dsh', 'profiles', 'desktop')
let report, temporary
try {
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--real-model') continue
    if (args[i] === '--report' && args[i + 1] && !args[i + 1].startsWith('--')) { i++; continue }
    throw Error('Usage: npm run test:real -- [--real-model] [--report /tmp/report.json]')
  }
  if (existsSync(reportPath) && !lstatSync(reportPath).isFile()) throw Error('Report must be a regular file, never a symlink')
  const reportDirectory = realpathSync(dirname(reportPath))
  const tempRoots = [realpathSync(tmpdir()), realpathSync('/tmp')]
  if (!tempRoots.some(base => reportDirectory === base || reportDirectory.startsWith(base + sep))) throw Error('E2E reports must be written under a temporary directory')
  if (!existsSync(executable) || !existsSync(profile)) throw Error('Installed Electron and desktop profile required; set DSH_NODE_EXECUTABLE, DSH_INSTALL_DIR, DSH_PROFILE_DIR. Missing prerequisites are FAIL, never SKIP.')
  if (args.includes('--real-model') && !['DSH_E2E_MODEL_URL', 'DSH_E2E_MODEL', 'DSH_E2E_MODEL_API_KEY'].every(key => process.env[key])) throw Error('--real-model requires DSH_E2E_MODEL_URL (chat/completions endpoint), DSH_E2E_MODEL and DSH_E2E_MODEL_API_KEY; no real profile credentials are read')
  temporary = realpathSync(mkdtempSync(join(tmpdir(), 'd-trash-real-')))
  const child = spawnSync(executable, [fileURLToPath(new URL('./e2e-real-worker.cjs', import.meta.url)), ...(args.includes('--real-model') ? ['--real-model'] : [])], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', DSH_INSTALL_DIR: install, DSH_PROFILE_DIR: profile, DSH_E2E_TEMP: temporary },
    encoding: 'utf8', timeout: 420_000, maxBuffer: 8 * 1024 * 1024,
  })
  if (child.stderr) process.stderr.write(child.stderr)
  const lines = (child.stdout || '').split('\n')
  const payload = lines.findLast(line => line.startsWith('E2E_RESULT '))
  report = payload ? JSON.parse(payload.slice(11)) : { passed: false, checks: [], error: child.error?.message || `Electron exited ${child.status}/${child.signal} without report`, output: lines.slice(-25) }
  for (const name of ['IM-like continuous concurrent session automatically falls back to LLM',
    'large transcript chunk extraction + final merge saves Markdown before automatic trash',
    'chunk failure still moves directly to trash with phase/reason and no artifact']) {
    if (!report.checks.some(check => check.name === name && check.passed)) {
      report.passed = false
      report.error ||= `Required check did not pass: ${name}`
    }
  }
  if (child.status !== 0 || child.error || child.signal) report.passed = false
} catch (error) { report = { passed: false, checks: [], error: error.message }; reportPath = join(realpathSync(tmpdir()), `d-trash-e2e-failure-${process.pid}.json`) }
finally { if (temporary) rmSync(temporary, { recursive: true, force: true }) }
report.cleaned = !temporary || !existsSync(temporary)
report.reportPath = reportPath
writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n')
for (const check of report.checks) console.log(`${check.passed ? 'PASS' : 'FAIL'}: ${check.name}${check.error ? ': ' + check.error : ''}`)
console.log(`${report.passed ? 'PASS' : 'FAIL'}: installed Electron E2E (${report.checks.length} checks). JSON: ${reportPath}`)
if (report.error) console.error(report.error)
console.log('用户验收清单：确认报告全部 PASS；在获授权的测试会话确认持续并发输入自动改用 LLM 且显示来源；确认产物路径可复制及重载可见。GUI 视觉与真实模型质量不由默认 harness 证明。')
process.exitCode = report.passed ? 0 : 1
