import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const gate = join(root, 'scripts', 'sync-gate.mjs')
const OLD_PIN = '8f7614639e7f3792a6f9337d8742a80a232bd596' // v3.38.2, what the repo pinned before this sync
const PIN = 'b36a974c487bce058a2374a25a19958b21971777' // upstream main, the new pin
const RELEASE = '6ac8fc35e542f97f803031191513d17d99ba4999' // v3.41.0, 10 commits behind PIN

function run(args) {
  return spawnSync(process.execPath, [gate, ...args], { encoding: 'utf8' })
}

function call(current, candidate, status) {
  const args = ['--current', current, '--candidate', candidate]
  if (status !== undefined) args.push('--status', status)
  return run(args)
}

test('sync gate exports decideSync without running the CLI on import', async () => {
  const exitCodeBefore = process.exitCode
  let stdout = ''
  let stderr = ''
  const writeStdout = process.stdout.write
  const writeStderr = process.stderr.write
  process.stdout.write = (chunk) => { stdout += chunk; return true }
  process.stderr.write = (chunk) => { stderr += chunk; return true }
  let mod
  try {
    mod = await import(pathToFileURL(gate).href)
  } finally {
    process.stdout.write = writeStdout
    process.stderr.write = writeStderr
  }
  const exitCodeAfterImport = process.exitCode
  if (exitCodeAfterImport !== exitCodeBefore) process.exitCode = exitCodeBefore
  assert.equal(typeof mod.decideSync, 'function')
  assert.equal(exitCodeAfterImport, exitCodeBefore, 'importing sync-gate.mjs must not set process.exitCode')
  assert.equal(stdout, '', 'importing sync-gate.mjs must not write to stdout')
  assert.equal(stderr, '', 'importing sync-gate.mjs must not print usage')

  const cases = [
    [OLD_PIN, RELEASE, 'ahead', 'proceed'],
    [PIN, RELEASE, 'behind', 'skip'],
    [OLD_PIN, RELEASE, 'identical', 'skip'],
    [PIN, PIN, undefined, 'skip'],
    [PIN, RELEASE, 'diverged', 'refuse'],
    [PIN, RELEASE, 'weird', 'refuse'],
    ['not-a-sha', RELEASE, 'ahead', 'refuse'],
  ]
  for (const [current, candidate, status, decision] of cases) {
    assert.equal(
      mod.decideSync({ current, candidate, status }).decision,
      decision,
      'status ' + JSON.stringify(status),
    )
  }
  assert.equal(process.exitCode, exitCodeBefore)
})

test('sync workflow compares pinned commit as base against the release head', () => {
  const workflow = readFileSync(join(root, '.github', 'workflows', 'sync-upstream.yml'), 'utf8')
  const compareLine = workflow.split('\n').find((line) => line.includes('gh api') && line.includes('/compare/'))
  assert.ok(compareLine, 'workflow should call the GitHub compare API')
  assert.ok(compareLine.includes('compare/${current}...${sha}'), 'compare must use pinned $current as base and release $sha as head')
  assert.ok(!compareLine.includes('compare/${sha}...${current}'), 'compare operands must not be reversed')
})

test('sync gate proceeds only when the release commit is ahead of the pin', () => {
  const r = call(OLD_PIN, RELEASE, 'ahead')
  assert.equal(r.status, 0)
  assert.equal(r.stdout.trim(), 'proceed')
})

test('sync gate skips when the pin is ahead of the latest release', () => {
  // The exact state after pinning main: v3.41.0 is 10 commits behind the pin.
  const r = call(PIN, RELEASE, 'behind')
  assert.equal(r.status, 0)
  assert.equal(r.stdout.trim(), 'skip')
  assert.match(r.stderr, /refusing to move vendored skills backwards/i)
})

test('sync gate treats identical commits as already synced', () => {
  for (const status of ['identical', undefined]) {
    const r = call(PIN, PIN, status)
    assert.equal(r.status, 0)
    assert.equal(r.stdout.trim(), 'skip')
  }
  const apiSaysSame = call(OLD_PIN, RELEASE, 'identical')
  assert.equal(apiSaysSame.status, 0)
  assert.equal(apiSaysSame.stdout.trim(), 'skip')
})

test('sync gate refuses diverged history', () => {
  const r = call(PIN, RELEASE, 'diverged')
  assert.equal(r.status, 1)
  assert.equal(r.stdout.trim(), 'refuse')
  assert.match(r.stderr, /diverged/)
})

test('sync gate refuses unknown, missing, empty, or malformed inputs', () => {
  for (const status of ['weird', '', undefined, 'AHEAD', 'null']) {
    const r = call(PIN, RELEASE, status)
    assert.equal(r.status, 1, 'status ' + JSON.stringify(status))
    assert.equal(r.stdout.trim(), 'refuse')
  }
  const bad = call('not-a-sha', RELEASE, 'ahead')
  assert.equal(bad.status, 1)
  assert.equal(bad.stdout.trim(), 'refuse')
})

test('sync gate exits 2 without a decision when arguments are missing', () => {
  const r = run([])
  assert.equal(r.status, 2)
  assert.equal(r.stdout.trim(), '')
  assert.match(r.stderr, /usage: sync-gate\.mjs/)
})
