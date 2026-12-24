import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const workflowsDir = join(root, '.github', 'workflows')
const yaml = await import('js-yaml')

const workflowFiles = readdirSync(workflowsDir).filter((name) => /\.ya?ml$/.test(name)).sort()
const workflowText = new Map(workflowFiles.map((name) => [name, readFileSync(join(workflowsDir, name), 'utf8')]))
const workflows = new Map(workflowFiles.map((name) => [name, yaml.load(workflowText.get(name))]))

function findStep(workflow, id) {
  for (const job of Object.values(workflow.jobs ?? {})) {
    for (const step of job.steps ?? []) {
      if (step.id === id) return step
    }
  }
  return undefined
}

test('every workflow job that runs npm installs the exact npm 12 release first', () => {
  assert.ok(workflowFiles.length > 0)
  const workflowsUsingNpm = new Set()
  let npmJobs = 0

  for (const [file, workflow] of workflows) {
    assert.equal(typeof workflow, 'object', file + ' should parse as a workflow object')
    assert.ok(workflow.jobs && Object.keys(workflow.jobs).length > 0, file + ' should declare jobs')
    for (const [jobName, job] of Object.entries(workflow.jobs)) {
      const steps = job.steps ?? []
      const firstNpm = steps.findIndex((step) => typeof step.run === 'string' && /\bnpm\b/.test(step.run))
      if (firstNpm === -1) continue

      const where = `${file}:${jobName}`
      npmJobs += 1
      workflowsUsingNpm.add(file)
      assert.equal(steps[firstNpm].name, 'Install npm 12', where + ' must install npm before any npm command')
      assert.equal(steps[firstNpm].run, 'npm install -g npm@12.2.3', where + ' must pin npm 12.2.3')
      assert.equal(steps[firstNpm + 1]?.run, 'npm --version', where + ' should record the npm version after installing it')

      for (const step of steps) {
        if (typeof step.run !== 'string') continue
        for (const match of step.run.matchAll(/npm\s+install\s+-g\s+npm@(\S+)/g)) {
          assert.equal(match[1], '12.2.3', where + ' must not install a different npm version')
        }
      }
    }
  }

  assert.equal(npmJobs, 6, 'expected every current workflow to have a job that runs npm')
  assert.deepEqual([...workflowsUsingNpm].sort(), workflowFiles)
})

const publishWorkflow = workflows.get('publish.yml')
const testJob = publishWorkflow.jobs.test
const publishJob = publishWorkflow.jobs.publish
const publishRaw = workflowText.get('publish.yml')

test('publish workflow isolates OIDC publishing from tests and publishes directly with provenance', () => {
  assert.ok(publishWorkflow, 'publish.yml should exist')
  // Only the publish job may mint an OIDC token. In particular, dependency
  // install and tests must not inherit a publish-capable identity.
  assert.deepEqual(publishWorkflow.permissions, { contents: 'read' })
  assert.equal(testJob.permissions, undefined)
  assert.equal(testJob.environment, undefined)
  assert.ok(testJob.steps.some((step) => step.run === 'npm ci'))
  assert.ok(testJob.steps.some((step) => step.run === 'npm test'))
  assert.ok(Object.hasOwn(publishWorkflow.on ?? {}, 'workflow_dispatch'))

  assert.doesNotMatch(publishRaw, /\bNPM_TOKEN\b|\bNODE_AUTH_TOKEN\b|\bsecrets\./)
  assert.doesNotMatch(publishRaw, /\bnpm\s+stage\b|Staged Packages|Report approval step/)
  assert.ok(publishRaw.includes('npm publish --access public --provenance'))

  assert.deepEqual(Object.keys(publishWorkflow.jobs), ['test', 'publish'])
  assert.equal(publishJob.needs, 'test')
  assert.equal(publishJob.environment, 'npm')
  assert.deepEqual(publishJob.permissions, { contents: 'read', 'id-token': 'write' })
  assert.deepEqual(publishJob.concurrency, { group: 'publish-npm', 'cancel-in-progress': false, queue: 'max' })

  const steps = publishJob.steps
  const setupNode = steps.find((step) => typeof step.uses === 'string' && step.uses.startsWith('actions/setup-node@'))
  assert.ok(setupNode, 'publish workflow should configure Node')
  assert.equal(setupNode.with['node-version'], 22)
  assert.equal(setupNode.with['registry-url'], 'https://registry.npmjs.org')

  const order = findStep(publishWorkflow, 'order')
  assert.ok(order)
  assert.match(order.run, /git ls-remote --tags --refs origin 'refs\/tags\/v\*'/)
  assert.match(order.run, /sort -V/)

  const check = findStep(publishWorkflow, 'check')
  assert.ok(check)
  assert.equal(check.if, "steps.order.outputs.state == 'current'")
  assert.match(check.run, /npm view "dsh-ce@\$\{version\}" version/)

  const publish = findStep(publishWorkflow, 'publish')
  assert.ok(publish)
  assert.equal(publish.if, "steps.order.outputs.state == 'current' && steps.check.outputs.state == 'new'")
  assert.equal(publish.env, undefined)
  assert.ok(publish.run.includes('npm publish --access public --provenance'))
  assert.doesNotMatch(publish.run, /\bNPM_TOKEN\b|\bNODE_AUTH_TOKEN\b|\bsecrets\./)

  const verify = findStep(publishWorkflow, 'verify')
  assert.ok(verify)
  assert.equal(verify['timeout-minutes'], 12)
  assert.equal(verify.env.VERIFY_TIMEOUT_SECONDS, '600')
  assert.equal(verify.env.VERIFY_INTERVAL_SECONDS, '10')
  assert.equal(verify.env.VERIFY_LOOKUP_TIMEOUT_SECONDS, '20')

  const report = findStep(publishWorkflow, 'report')
  assert.ok(report)
  assert.equal(report.if, 'always()')
})

const VERSION = '0.1.13'

const SIMPLE_FAKE_NPM = [
  '#!/usr/bin/env bash',
  'printf \'%s\\n\' "$@" > "$FAKE_NPM_ARGS"',
  'if [ -n "${FAKE_NPM_STDOUT:-}" ]; then printf \'%s\\n\' "$FAKE_NPM_STDOUT"; fi',
  'if [ -n "${FAKE_NPM_STDERR:-}" ]; then printf \'%s\\n\' "$FAKE_NPM_STDERR" >&2; fi',
  'exit "${FAKE_NPM_EXIT:-0}"',
  '',
].join('\n')

function runShell(script, { version = VERSION, fakeNpm = SIMPLE_FAKE_NPM, fakeGit, env = {} } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-ce-workflow-'))
  try {
    const binDir = join(dir, 'bin')
    const argsFile = join(dir, 'npm-args')
    const outputFile = join(dir, 'github-output')
    mkdirSync(binDir)
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'dsh-ce', version }))
    writeFileSync(join(binDir, 'npm'), fakeNpm)
    chmodSync(join(binDir, 'npm'), 0o755)
    if (fakeGit) {
      writeFileSync(join(binDir, 'git'), fakeGit)
      chmodSync(join(binDir, 'git'), 0o755)
    }

    const result = spawnSync('bash', ['-c', script], {
      cwd: dir,
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: binDir + ':' + process.env.PATH,
        RUNNER_TEMP: dir,
        GITHUB_OUTPUT: outputFile,
        FAKE_NPM_ARGS: argsFile,
        ...env,
      },
    })
    return {
      status: result.status,
      stdout: result.stdout,
      stderr: result.stderr,
      output: existsSync(outputFile) ? readFileSync(outputFile, 'utf8') : '',
      args: existsSync(argsFile) ? readFileSync(argsFile, 'utf8').trimEnd().split('\n') : [],
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const FAKE_GIT = [
  '#!/usr/bin/env bash',
  'if [ -n "${FAKE_GIT_STDOUT:-}" ]; then printf \'%s\\n\' "$FAKE_GIT_STDOUT"; fi',
  'if [ -n "${FAKE_GIT_STDERR:-}" ]; then printf \'%s\\n\' "$FAKE_GIT_STDERR" >&2; fi',
  'exit "${FAKE_GIT_EXIT:-0}"',
  '',
].join('\n')

const lsRemoteTags = (versions) =>
  versions.map((version) => `${'a'.repeat(40)}\trefs/tags/v${version}`).join('\n')

function runOrder(options) {
  return runShell(findStep(publishWorkflow, 'order').run, {
    ...options,
    fakeGit: FAKE_GIT,
    env: {
      FAKE_GIT_STDOUT: lsRemoteTags(options.tags ?? []),
      FAKE_GIT_EXIT: String(options.exitCode ?? 0),
      FAKE_GIT_STDERR: options.stderr ?? '',
    },
  })
}

test('release order accepts only the newest stable tag and skips superseded tags', () => {
  for (const { version, tags } of [
    { version: '0.1.13', tags: ['0.1.12', '0.1.13'] },
    { version: '0.10.0', tags: ['0.9.9', '0.10.0'] },
  ]) {
    const result = runOrder({ version, tags })
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.output, 'state=current\n')
    assert.doesNotMatch(result.stdout, /superseded/)
  }

  for (const { version, tags, newer } of [
    { version: '0.1.13', tags: ['0.1.12', '0.1.13', '0.1.14'], newer: 'v0.1.14' },
    { version: '0.9.9', tags: ['0.9.9', '0.10.0'], newer: 'v0.10.0' },
  ]) {
    const result = runOrder({ version, tags })
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.output, 'state=superseded\n')
    assert.ok(result.stdout.includes(`v${version} is superseded by ${newer}; skipping npm publication.`))
  }
})

test('release order fails closed when tags cannot be listed, the version is untagged, or no release tag exists', () => {
  const apiFailure = runOrder({ tags: ['0.1.13'], exitCode: 128, stderr: 'fatal: could not read from remote repository' })
  assert.equal(apiFailure.status, 1)
  assert.equal(apiFailure.output, '')
  assert.match(apiFailure.stdout, /could not list release tags on origin; refusing to publish/)

  const untagged = runOrder({ version: '0.1.14', tags: ['0.1.12', '0.1.13'] })
  assert.equal(untagged.status, 1)
  assert.equal(untagged.output, '')
  assert.match(untagged.stdout, /package version 0\.1\.14 has no release tag v0\.1\.14 on origin; refusing to publish/)

  const noTags = runOrder({ tags: [] })
  assert.notEqual(noTags.status, 0)
  assert.equal(noTags.output, '')
})

function runCheck({ exitCode = 0, stdout = exitCode === 0 ? VERSION : '', stderr = exitCode === 0 ? '' : 'npm error code E404' } = {}) {
  return runShell(findStep(publishWorkflow, 'check').run, {
    env: {
      FAKE_NPM_EXIT: String(exitCode),
      FAKE_NPM_STDOUT: stdout,
      FAKE_NPM_STDERR: stderr,
    },
  })
}

test('release-state check skips only a version npm already serves', () => {
  const published = runCheck({ exitCode: 0 })
  assert.equal(published.status, 0, published.stderr)
  assert.equal(published.output, 'state=published\n')
  assert.deepEqual(published.args, ['view', `dsh-ce@${VERSION}`, 'version'])

  const absent = runCheck({
    exitCode: 1,
    stderr: 'npm error code E404\nnpm error 404 No match found for version 0.1.13',
  })
  assert.equal(absent.status, 0, absent.stderr)
  assert.equal(absent.output, 'state=new\n')
  assert.deepEqual(absent.args, ['view', `dsh-ce@${VERSION}`, 'version'])
})

test('release-state check fails closed on lookup failures other than an explicit missing version', () => {
  for (const [label, options] of [
    ['authentication failure', { exitCode: 1, stderr: 'npm error code E401\nnpm error 401 Unauthorized' }],
    ['registry outage', { exitCode: 1, stderr: 'npm error code E503\nnpm error 503 Service Unavailable' }],
    ['unexpected successful response', { exitCode: 0, stdout: '0.1.12' }],
  ]) {
    const result = runCheck(options)
    assert.notEqual(result.status, 0, label + ' should fail closed')
    assert.equal(result.output, '', label + ' must not classify the version for publication')
  }
})

test('publish step invokes npm 12 direct publish with provenance and public access', () => {
  const npmOutput = `+ dsh-ce@${VERSION}\nnpm notice Publishing to https://registry.npmjs.org with tag latest and public access`
  const result = runShell(findStep(publishWorkflow, 'publish').run, {
    env: { FAKE_NPM_STDOUT: npmOutput, FAKE_NPM_EXIT: '0' },
  })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.output, 'mode=published\n')
  assert.deepEqual(result.args, ['publish', '--access', 'public', '--provenance'])
  for (const line of npmOutput.split('\n')) {
    assert.ok(result.stdout.includes(line), `npm output should be shown verbatim: ${line}`)
  }
  assert.doesNotMatch(result.stdout, /staged|approval/i)
})

test('publish step propagates npm failures and reports no success state', () => {
  const result = runShell(findStep(publishWorkflow, 'publish').run, {
    env: {
      FAKE_NPM_EXIT: '7',
      FAKE_NPM_STDERR: 'npm error code E403\nnpm error 403 Forbidden - PUT https://registry.npmjs.org/dsh-ce',
    },
  })
  assert.equal(result.status, 7)
  assert.equal(result.output, '')
  assert.equal(result.stdout, '')
  assert.match(result.stderr, /npm error code E403/)
})

test('a duplicate publish rejection is recoverable only by verifying what npm actually serves', () => {
  const result = runShell(findStep(publishWorkflow, 'publish').run, {
    env: {
      FAKE_NPM_EXIT: '1',
      FAKE_NPM_STDERR: [
        'npm error code E403',
        'npm error 403 403 Forbidden - PUT https://registry.npmjs.org/dsh-ce',
        `npm error 403 You cannot publish over the previously published versions: ${VERSION}.`,
      ].join('\n'),
    },
  })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.output, 'mode=already-accepted\n')
  assert.match(result.stdout, /npm rejected this publish as a duplicate/)
  assert.match(result.stderr, /cannot publish over the previously published versions/)
  assert.doesNotMatch(result.stdout, /Verified|Published dsh-ce@/)

  // The following verify step still has to see both registry values; a
  // duplicate rejection alone never counts as a successful release.
  const notYet = runVerify({ versionExit: 1 })
  assert.notEqual(notYet.status, 0)
  const verified = runVerify()
  assert.equal(verified.status, 0, verified.stderr)
})

const VERIFY_FAKE_NPM = [
  '#!/usr/bin/env bash',
  'if [ "$1" = "view" ] && [[ "$2" == dsh-ce@* ]] && [ "$3" = "version" ]; then',
  '  printf \'%s\\n\' "${FAKE_NPM_VERSION:-}"',
  '  exit "${FAKE_NPM_VERSION_EXIT:-0}"',
  'fi',
  'if [ "$1" = "view" ] && [ "$2" = "dsh-ce" ] && [ "$3" = "dist-tags.latest" ]; then',
  '  printf \'%s\\n\' "${FAKE_NPM_LATEST:-}"',
  '  exit "${FAKE_NPM_LATEST_EXIT:-0}"',
  'fi',
  'echo "unexpected npm invocation: $*" >&2',
  'exit 99',
  '',
].join('\n')

const PROCESSING_VERIFY_FAKE_NPM = [
  '#!/usr/bin/env bash',
  'counter="${FAKE_NPM_ARGS}.verify-counter"',
  'calls=$(cat "$counter" 2>/dev/null || printf 0)',
  'calls=$((calls + 1))',
  'printf \'%s\\n\' "$calls" > "$counter"',
  'if [ "$calls" -le "${FAKE_NPM_NOT_READY_CALLS:-2}" ]; then',
  '  echo "npm error code E404" >&2',
  '  echo "npm error 404 No match found for version ${VERSION}" >&2',
  '  exit 1',
  'fi',
  'if [ "$1" = "view" ] && [[ "$2" == dsh-ce@* ]] && [ "$3" = "version" ]; then',
  `  printf '%s\\n' '${VERSION}'`,
  '  exit 0',
  'fi',
  'if [ "$1" = "view" ] && [ "$2" = "dsh-ce" ] && [ "$3" = "dist-tags.latest" ]; then',
  `  printf '%s\\n' '${VERSION}'`,
  '  exit 0',
  'fi',
  'echo "unexpected npm invocation: $*" >&2',
  'exit 99',
  '',
].join('\n')

function runVerify({
  version = VERSION,
  versionExit = 0,
  latest = VERSION,
  latestExit = 0,
  timeout = '0',
  interval = '0',
  lookupTimeoutSeconds = '20',
  fakeNpm = VERIFY_FAKE_NPM,
  extraEnv = {},
} = {}) {
  return runShell(findStep(publishWorkflow, 'verify').run, {
    fakeNpm,
    env: {
      FAKE_NPM_VERSION: version,
      FAKE_NPM_VERSION_EXIT: String(versionExit),
      FAKE_NPM_LATEST: latest,
      FAKE_NPM_LATEST_EXIT: String(latestExit),
      VERIFY_TIMEOUT_SECONDS: timeout,
      VERIFY_INTERVAL_SECONDS: interval,
      VERIFY_LOOKUP_TIMEOUT_SECONDS: lookupTimeoutSeconds,
      ...extraEnv,
    },
  })
}

test('verification confirms both the exact published version and npm latest', () => {
  const result = runVerify()
  assert.equal(result.status, 0, result.stderr)
  assert.ok(result.stdout.includes(`Verified dsh-ce@${VERSION} is on npm and tagged latest.`))
})

test('verification waits for npm to finish processing a newly accepted publish', () => {
  const result = runVerify({
    fakeNpm: PROCESSING_VERIFY_FAKE_NPM,
    timeout: '5',
    extraEnv: { FAKE_NPM_NOT_READY_CALLS: '2' },
  })
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /Waiting for npm to expose dsh-ce@0\.1\.13 and move latest to it \(attempt 1; polling for up to 5s\)/)
  assert.ok(result.stdout.includes(`Verified dsh-ce@${VERSION} is on npm and tagged latest.`))
  assert.doesNotMatch(result.stdout, /attempt 2;/)
})

test('verification kills hung lookups at the OS timeout and stops starting attempts after its deadline', () => {
  // The child outlives a killed parent on some runners. File redirection in
  // the workflow ensures that it cannot keep the command substitution open.
  const hangingNpm = ['#!/usr/bin/env bash', 'sleep 8', 'exit 0', ''].join('\n')
  const started = Date.now()
  const result = runVerify({
    fakeNpm: hangingNpm,
    timeout: '1',
    interval: '0',
    lookupTimeoutSeconds: '1',
  })
  const elapsed = Date.now() - started
  assert.notEqual(result.status, 0)
  assert.match(result.stdout + result.stderr, /could not read dsh-ce@0\.1\.13 from npm after 1s of polling/)
  assert.match(result.stdout + result.stderr, /could not read npm's latest tag after 1s of polling/)
  assert.doesNotMatch(result.stdout, /attempt /)
  assert.ok(elapsed >= 1500, `both lookups should have reached the timeout (elapsed ${elapsed}ms)`)
  assert.ok(elapsed < 5000, `hung lookups should be killed promptly (elapsed ${elapsed}ms)`)
})

test('verification fails when the version is missing or mismatched, latest points elsewhere, or npm cannot be read', () => {
  for (const [label, options, pattern] of [
    ['version lookup error', { versionExit: 1 }, /could not read dsh-ce@0\.1\.13 from npm after 0s of polling/],
    ['version mismatch', { version: '0.1.12' }, /expected npm to serve dsh-ce@0\.1\.13, but it returned '0\.1\.12'/],
    ['latest lookup error', { latestExit: 1 }, /could not read npm's latest tag after 0s of polling/],
    ['latest mismatch', { latest: '0.1.12' }, /published dsh-ce@0\.1\.13, but npm's latest tag is '0\.1\.12'/],
  ]) {
    const result = runVerify(options)
    assert.notEqual(result.status, 0, label + ' should fail')
    assert.match(result.stdout + result.stderr, pattern, label)
    assert.doesNotMatch(result.stdout, /Verified/, label)
  }
})

const reportRun = findStep(publishWorkflow, 'report').run

function runReport({ orderState = '', checkState = '', publishOutcome = '', publishMode = '', verifyOutcome = '' } = {}) {
  return runShell(reportRun, {
    env: {
      ORDER_STATE: orderState,
      CHECK_STATE: checkState,
      PUBLISH_OUTCOME: publishOutcome,
      PUBLISH_MODE: publishMode,
      VERIFY_OUTCOME: verifyOutcome,
    },
  })
}

test('report step announces a verified direct publish, verified already-published rerun, and superseded tags without asking for approval', () => {
  const publishedNow = runReport({ orderState: 'current', checkState: 'new', publishOutcome: 'success', verifyOutcome: 'success' })
  assert.equal(publishedNow.status, 0, publishedNow.stderr)
  assert.ok(publishedNow.stdout.includes(`Published dsh-ce@${VERSION} directly to npm with trusted publishing; npm publish was asked to attach provenance.`))
  assert.doesNotMatch(publishedNow.stdout, /approval|staged|2FA/i)

  const already = runReport({ orderState: 'current', checkState: 'published', publishOutcome: 'skipped', verifyOutcome: 'success' })
  assert.equal(already.status, 0, already.stderr)
  assert.ok(already.stdout.includes(`dsh-ce@${VERSION} is already published; the version and latest tag were verified.`))
  assert.doesNotMatch(already.stdout, /approval|staged|2FA/i)

  const recovered = runReport({
    orderState: 'current',
    checkState: 'new',
    publishOutcome: 'success',
    publishMode: 'already-accepted',
    verifyOutcome: 'success',
  })
  assert.equal(recovered.status, 0, recovered.stderr)
  assert.ok(recovered.stdout.includes(`dsh-ce@${VERSION} had already been accepted by an earlier npm publish attempt; the version and latest tag were verified.`))
  assert.doesNotMatch(recovered.stdout, /Published dsh-ce@|approval|staged|2FA/i)

  const superseded = runReport({ orderState: 'superseded', publishOutcome: 'skipped', verifyOutcome: 'skipped' })
  assert.equal(superseded.status, 0, superseded.stderr)
  assert.ok(superseded.stdout.includes(`v${VERSION} is superseded by a newer release; nothing was published.`))
  assert.doesNotMatch(superseded.stdout, /approval|staged|2FA/i)
})

test('report step fails closed on an impossible or incomplete release outcome', () => {
  for (const states of [
    {},
    { orderState: 'current', checkState: 'new' },
    { orderState: 'current', checkState: 'new', publishOutcome: 'failure', verifyOutcome: 'skipped' },
    { orderState: 'current', checkState: 'new', publishOutcome: 'success', verifyOutcome: 'failure' },
    { orderState: 'current', checkState: 'published' },
    { orderState: 'current', checkState: 'published', publishOutcome: 'skipped' },
    { orderState: 'current', checkState: 'published', publishOutcome: 'skipped', verifyOutcome: 'failure' },
    { orderState: 'current', checkState: 'published', publishOutcome: 'success', verifyOutcome: 'success' },
    { orderState: 'superseded' },
    { orderState: 'superseded', checkState: 'new', publishOutcome: 'success', verifyOutcome: 'success' },
  ]) {
    const result = runReport(states)
    assert.notEqual(result.status, 0, JSON.stringify(states) + ' should fail')
    assert.match(result.stdout, /unexpected release outcome/)
    assert.doesNotMatch(result.stdout, /Published dsh-ce|already published|nothing was published/)
  }
})

test('README documents automatic direct trusted publishing and the one-time owner configuration', () => {
  const readme = readFileSync(join(root, 'README.md'), 'utf8')
  assert.match(readme, /npm publish --access public --provenance/)
  assert.match(readme, /npm trust github dsh-ce --file publish\.yml --repo michael-wojcik\/dsh-ce --env npm --allow-publish/)
  assert.match(readme, /environment `npm`/)
  assert.match(readme, /no stored npm token/i)
  assert.doesNotMatch(readme, /except for npm's 2FA approval|npm staging and approval|approves it with 2FA|requires this for every publish|stages with `npm stage publish|use GitHub OIDC for npm staging/i)
})

test('package dependency installs need no npm 12 allowlist', () => {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  for (const hook of ['preinstall', 'install', 'postinstall', 'prepare']) {
    assert.equal(pkg.scripts[hook], undefined, 'root package should not require an install lifecycle hook: ' + hook)
  }

  const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'))
  const installed = Object.entries(lock.packages).filter(([name]) => name !== '')
  assert.deepEqual(installed.map(([name]) => name).sort(), ['node_modules/argparse', 'node_modules/js-yaml'])
  for (const [name, entry] of installed) {
    assert.match(entry.resolved, /^https:\/\/registry\.npmjs\.org\//, name + ' should be a public registry tarball')
    assert.equal(entry.hasInstallScript, undefined, name + ' should not have an install script')
    assert.equal(entry.link, undefined, name + ' should not be a linked/git dependency')
  }
})
