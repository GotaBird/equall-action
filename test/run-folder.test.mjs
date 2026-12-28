import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Runs the "Equall" step of action.yml as it is written, with a stand-in for npx that records
// where it starts and what it receives.

function equallStep() {
  const yml = readFileSync(new URL('../action.yml', import.meta.url), 'utf8').split('\n')
  const start = yml.indexOf('      run: |', yml.indexOf('    - name: Equall')) + 1
  const end = yml.findIndex((line, i) => i > start && line !== '' && !line.startsWith('        '))
  return yml.slice(start, end).map((line) => line.slice(8)).join('\n')
}

const NPX = `#!/usr/bin/env node
const fs = require('fs')
const args = process.argv.slice(2)
fs.appendFileSync(process.env.CALLS, JSON.stringify({ cwd: process.cwd(), files: fs.readdirSync('.'), args }) + '\\n')
if (args.includes('--version')) process.stdout.write('0.4.0')
else process.exit(Number(process.env.EXIT_CODE || 0))
`

function run(env) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'equall-step-')))
  try {
    for (const dir of ['bin', 'temp', 'repo', 'repo/apps', 'repo/apps/my site']) mkdirSync(join(root, dir))
    writeFileSync(join(root, 'repo/.npmrc'), 'fund=false\n')
    writeFileSync(join(root, 'bin/npx'), NPX)
    chmodSync(join(root, 'bin/npx'), 0o755)
    const vars = {
      PATH: `${join(root, 'bin')}:${process.env.PATH}`, HOME: root, RUNNER_TEMP: join(root, 'temp'), CALLS: join(root, 'calls'),
      FAIL_ON: 'critical', SCAN_PATH: '.', BASE_INPUT: '', LEVEL: 'AA', EQUALL_VERSION: '^0.4.0', REPORT: 'false', COMMENT: 'false',
      ...env(root),
    }
    const { status, stderr } = spawnSync('bash', ['-c', equallStep()], { cwd: join(root, 'repo'), env: vars, encoding: 'utf8' })
    const calls = existsSync(vars.CALLS) ? readFileSync(vars.CALLS, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : []
    return { root, status, stderr, calls, repoStatus: execFileSync('ls', ['-A', join(root, 'repo')], { encoding: 'utf8' }).trim().split('\n') }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

const pullRequest = { GITHUB_EVENT_NAME: 'pull_request', GITHUB_BASE_REF: 'main' }
const scanned = (call) => call.args[call.args.indexOf('scan') + 1]

for (const [name, vars, count] of [
  ['a report-only scan', {}, 1],
  ['a pull request check', pullRequest, 1],
  ['a check against a given base', { BASE_INPUT: 'origin/dev' }, 1],
  ['a check that comments', { ...pullRequest, COMMENT: 'true' }, 2],
]) {
  test(`${name} starts equall-cli from an empty folder and scans the repository`, () => {
    const { root, status, stderr, calls, repoStatus } = run(() => vars)
    assert.equal(status, 0, stderr)
    assert.equal(calls.length, count)
    for (const call of calls) {
      assert.deepEqual(call.files, [])
      assert.ok(call.cwd.startsWith(join(root, 'temp', 'equall-run-')), call.cwd)
    }
    assert.equal(scanned(calls.at(-1)), join(root, 'repo') + '/.')
    assert.deepEqual(repoStatus, ['.npmrc', 'apps'])
  })
}

test('path keeps its meaning: relative to the repository, or absolute', () => {
  const relative = run(() => ({ SCAN_PATH: 'apps/my site' }))
  assert.equal(scanned(relative.calls[0]), join(relative.root, 'repo/apps/my site'))
  const absolute = run((root) => ({ SCAN_PATH: join(root, 'repo/apps') }))
  assert.equal(scanned(absolute.calls[0]), join(absolute.root, 'repo/apps'))
  for (const path of ['D:\\a\\site', 'D:/a/site']) assert.equal(scanned(run(() => ({ SCAN_PATH: path })).calls[0]), path)
})

test('the step stops when the empty folder cannot be created', () => {
  for (const vars of [{}, { ...pullRequest, COMMENT: 'true' }]) {
    const { status, calls } = run((root) => ({ ...vars, RUNNER_TEMP: join(root, 'missing') }))
    assert.notEqual(status, 0)
    assert.deepEqual(calls, [])
  }
})

test('the exit code is the one of the check', () => {
  for (const vars of [pullRequest, { ...pullRequest, COMMENT: 'true' }]) {
    for (const code of [1, 2]) assert.equal(run(() => ({ ...vars, EXIT_CODE: String(code) })).status, code)
  }
})
