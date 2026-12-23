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

  assert.equal(npmJobs, 5, 'expected every current workflow to have a job that runs npm')
  assert.deepEqual([...workflowsUsingNpm].sort(), workflowFiles)
})

test('publish workflow authenticates only with OIDC and stages rather than publishing directly', () => {
  const workflow = workflows.get('publish.yml')
  assert.ok(workflow, 'publish.yml should exist')
  assert.deepEqual(workflow.permissions, { contents: 'read', 'id-token': 'write' })
  assert.ok(Object.hasOwn(workflow.on ?? {}, 'workflow_dispatch'))

  const workflowRaw = workflowText.get('publish.yml')
  assert.doesNotMatch(workflowRaw, /\bNPM_TOKEN\b/)
  assert.doesNotMatch(workflowRaw, /\bNODE_AUTH_TOKEN\b/)
  assert.doesNotMatch(workflowRaw, /\bsecrets\./)
  assert.doesNotMatch(workflowRaw, /\bnpm\s+stage\s+list\b/)
  assert.doesNotMatch(workflowRaw, /\bnpm\s+publish\b/)

  const jobs = Object.values(workflow.jobs)
  assert.equal(jobs.length, 1)
  const steps = jobs[0].steps
  const setupNode = steps.find((step) => typeof step.uses === 'string' && step.uses.startsWith('actions/setup-node@'))
  assert.ok(setupNode, 'publish workflow should configure Node')
  assert.equal(setupNode.with['node-version'], 22)
  assert.equal(setupNode.with['registry-url'], 'https://registry.npmjs.org')

  const check = findStep(workflow, 'check')
  assert.ok(check)
  assert.match(check.run, /npm view "dsh-ce@\$version" version/)
  assert.doesNotMatch(check.run, /stage list/)

  const stage = findStep(workflow, 'stage')
  assert.ok(stage)
  assert.equal(stage.if, "steps.check.outputs.state == 'new'")
  assert.equal(stage.env, undefined)
  assert.ok(stage.run.includes('npm --no-color stage publish --provenance --access public'))
  assert.doesNotMatch(stage.run, /\bnpm\s+publish\b/)
  assert.doesNotMatch(stage.run, /\bNPM_TOKEN\b|\bNODE_AUTH_TOKEN\b/)
})

const publishWorkflow = workflows.get('publish.yml')
const stageRun = findStep(publishWorkflow, 'stage').run
const reportRun = Object.values(publishWorkflow.jobs)[0].steps.find((step) => step.name === 'Report approval step').run
const VERSION = '0.1.10'
const STAGE_ID = '01234567-89ab-4cde-8f01-23456789abcd'
// npm 12.2.3 success and conflict lines mirror real Publish run output: the
// registry's body.error is printed verbatim, including its trailing period.
const STAGED_STDOUT = [
  `+ dsh-ce@${VERSION} (staged with id ${STAGE_ID})`,
  `npm notice stage package dsh-ce@${VERSION} has been staged with tag latest`,
].join('\n')
const CONFLICT_URL = 'https://registry.npmjs.org/-/stage/package/dsh-ce'
const CONFLICT_PHRASES = [
  'Cannot stage previously published version',
  'Cannot publish over previously staged version',
]
const NPM_ERROR_FOOTER = 'npm error A complete log of this run can be found in: /tmp/npm-debug.log'
const FAKE_NPM = [
  '#!/usr/bin/env bash',
  'printf \'%s\\n\' "$@" > "$FAKE_NPM_ARGS"',
  'if [ -n "${FAKE_NPM_STDOUT:-}" ]; then printf \'%s\\n\' "$FAKE_NPM_STDOUT"; fi',
  'if [ -n "${FAKE_NPM_STDERR:-}" ]; then printf \'%s\\n\' "$FAKE_NPM_STDERR" >&2; fi',
  'exit "${FAKE_NPM_EXIT:-0}"',
  '',
].join('\n')

function runStage({ exitCode = 0, stdout = '', stderr = '' } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-ce-stage-'))
  try {
    const binDir = join(dir, 'bin')
    const argsFile = join(dir, 'npm-args')
    const outputFile = join(dir, 'github-output')
    mkdirSync(binDir)
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'dsh-ce', version: VERSION }))
    writeFileSync(join(binDir, 'npm'), FAKE_NPM)
    chmodSync(join(binDir, 'npm'), 0o755)

    const result = spawnSync('bash', ['-c', stageRun], {
      cwd: dir,
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: binDir + ':' + process.env.PATH,
        RUNNER_TEMP: dir,
        GITHUB_OUTPUT: outputFile,
        FAKE_NPM_ARGS: argsFile,
        FAKE_NPM_EXIT: String(exitCode),
        FAKE_NPM_STDOUT: stdout,
        FAKE_NPM_STDERR: stderr,
      },
    })
    return {
      status: result.status,
      stdout: result.stdout,
      stderr: result.stderr,
      output: existsSync(outputFile) ? readFileSync(outputFile, 'utf8') : '',
      args: readFileSync(argsFile, 'utf8').trimEnd().split('\n'),
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

function runReport({ checkState = '', stageState = '' } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-ce-report-'))
  try {
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'dsh-ce', version: VERSION }))
    const result = spawnSync('bash', ['-c', reportRun], {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, CHECK_STATE: checkState, STAGE_STATE: stageState },
    })
    return { status: result.status, stdout: result.stdout, stderr: result.stderr }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

test('stage step invokes npm 12 staging with provenance and records a new staged release', () => {
  const result = runStage({ stdout: STAGED_STDOUT })
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(result.args, ['--no-color', 'stage', 'publish', '--provenance', '--access', 'public'])
  assert.equal(result.output, 'state=staged\n')
  for (const line of STAGED_STDOUT.split('\n')) {
    assert.ok(result.stdout.includes(line), `npm output should be shown verbatim: ${line}`)
  }
  assert.doesNotMatch(result.stdout, /already-exists/)
})

test('stage step treats registry duplicate-version E409 lines, with or without a trailing period, as already-exists', () => {
  for (const conflict of CONFLICT_PHRASES) {
    for (const [variant, ending] of [
      ['with trailing period', `"${VERSION}".`],
      ['without trailing period', `"${VERSION}"`],
    ]) {
      const label = `${conflict} (${variant})`
      const stderr = [
        'npm error code E409',
        `npm error 409 Conflict - POST ${CONFLICT_URL} - ${conflict} ${ending}`,
        NPM_ERROR_FOOTER,
      ].join('\n')
      const result = runStage({ exitCode: 1, stderr })
      assert.equal(result.status, 0, `${label}: ${result.stderr}`)
      assert.equal(result.output, 'state=already-exists\n', label)
      assert.ok(
        result.stdout.includes(
          `npm already records dsh-ce@${VERSION} as staged, published, or still processing; no new staging request was created.`,
        ),
        label,
      )
      assert.doesNotMatch(result.stdout, /awaiting approval|already-staged/i, label)
      assert.ok(result.stdout.includes(`npm error 409 Conflict - POST ${CONFLICT_URL}`), label)
    }
  }
})

test('stage step fails closed on authentication, network, and malformed or unrelated staging errors', () => {
  const conflictLine = ({
    prefix = 'npm error',
    status = '409 Conflict',
    verb = 'POST',
    url = CONFLICT_URL,
    phrase = CONFLICT_PHRASES[0],
    ending = `"${VERSION}".`,
  } = {}) => `${prefix} ${status} - ${verb} ${url} - ${phrase} ${ending}`
  const withCode = (...lines) => ['npm error code E409', ...lines, NPM_ERROR_FOOTER].join('\n')
  const cases = [
    ['unauthorized', 7, '', ['npm error code E401', 'npm error 401 Unauthorized - GET https://registry.npmjs.org/-/whoami'].join('\n')],
    ['server error', 1, '', ['npm error code E500', 'npm error 500 Internal Server Error - POST ' + CONFLICT_URL].join('\n')],
    ['registry unreachable', 1, '', 'npm error code EAI_AGAIN\nnpm error network request failed'],
    ['not found E404', 1, '', ['npm error code E404', `npm error 404 Not Found - POST ${CONFLICT_URL}`].join('\n')],
    ['E404 carrying duplicate wording', 1, '', ['npm error code E404', conflictLine({ status: '404 Not Found' })].join('\n')],
    ['different package', 1, '', withCode(conflictLine({ url: 'https://registry.npmjs.org/-/stage/package/other-package' }))],
    ['different registry host', 1, '', withCode(conflictLine({ url: 'https://registry.example.com/-/stage/package/dsh-ce' }))],
    ['different endpoint method', 1, '', withCode(conflictLine({ verb: 'PUT' }))],
    ['direct publish endpoint', 1, '', withCode(conflictLine({ verb: 'PUT', url: 'https://registry.npmjs.org/dsh-ce', phrase: 'Cannot publish over previously published version' }))],
    ['different version with trailing period', 1, '', withCode(conflictLine({ ending: '"0.1.9".' }))],
    ['version with a prefix match only', 1, '', withCode(conflictLine({ ending: `"${VERSION}.1".` }))],
    ['trailing junk after the period', 1, '', withCode(conflictLine({ ending: `"${VERSION}". extra` }))],
    ['two trailing periods', 1, '', withCode(conflictLine({ ending: `"${VERSION}"..` }))],
    ['trailing whitespace after the period', 1, '', withCode(conflictLine({ ending: `"${VERSION}". ` }))],
    ['trailing junk instead of a period', 1, '', withCode(conflictLine({ ending: `"${VERSION}" extra` }))],
    ['unrecognized E409 message', 1, '', withCode(conflictLine({ phrase: 'Version already exists' }))],
    ['near-miss conflict phrase', 1, '', withCode(conflictLine({ phrase: 'Cannot publish over a previously staged version' }))],
    ['conflict line with a non-error prefix', 1, '', withCode(conflictLine({ prefix: 'npm warn' }))],
    ['conflict line without npm error prefix', 1, '', withCode(`409 Conflict - POST ${CONFLICT_URL} - ${CONFLICT_PHRASES[0]} "${VERSION}".`)],
    ['conflict message without npm error code', 1, '', conflictLine()],
    ['conflict line with a different npm error code', 1, '', ['npm error code E500', conflictLine(), NPM_ERROR_FOOTER].join('\n')],
    ['error code without registry conflict line', 1, '', 'npm error code E409\nnpm error something else went wrong'],
  ]

  for (const [name, exitCode, stdout, stderr] of cases) {
    const result = runStage({ exitCode, stdout, stderr })
    assert.equal(result.status, exitCode, `${name}: should propagate npm exit status`)
    assert.equal(result.output, '', `${name}: must not record staged or already-exists state`)
  }
})

test('report step keeps approval wording for staged releases and neutral wording for already-exists', () => {
  const staged = runReport({ checkState: 'new', stageState: 'staged' })
  assert.equal(staged.status, 0, staged.stderr)
  assert.ok(staged.stdout.includes(`Staged dsh-ce@${VERSION}. A maintainer approves it with 2FA in npm Settings -> Staged Packages.`))

  const existing = runReport({ checkState: 'new', stageState: 'already-exists' })
  assert.equal(existing.status, 0, existing.stderr)
  assert.ok(
    existing.stdout.includes(
      `npm already records dsh-ce@${VERSION} as staged, published, or still processing. Check npm Settings -> Staged Packages or npm view dsh-ce@${VERSION}.`,
    ),
  )
  assert.doesNotMatch(existing.stdout, /awaiting approval|already-staged/i)

  const published = runReport({ checkState: 'published', stageState: '' })
  assert.equal(published.status, 0, published.stderr)
  assert.ok(published.stdout.includes(`dsh-ce@${VERSION} is already published; nothing to stage.`))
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
