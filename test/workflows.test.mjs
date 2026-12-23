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

const stageRun = findStep(workflows.get('publish.yml'), 'stage').run
const VERSION = '0.1.9'
const CONFLICT_URL = 'https://registry.npmjs.org/-/stage/package/dsh-ce'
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

test('stage step invokes npm 12 staging with provenance and records a new staged release', () => {
  const result = runStage({ stdout: `Staged dsh-ce@${VERSION} for approval` })
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(result.args, ['--no-color', 'stage', 'publish', '--provenance', '--access', 'public'])
  assert.equal(result.output, 'state=staged\n')
  assert.match(result.stdout, new RegExp(`Staged dsh-ce@${VERSION}`))
})

test('stage step treats only the registry duplicate-version E409 conflicts as already staged', () => {
  for (const conflict of [
    'Cannot stage previously published version',
    'Cannot publish over previously staged version',
  ]) {
    const stderr = [
      'npm error code E409',
      `npm error 409 Conflict - POST ${CONFLICT_URL} - ${conflict} "${VERSION}"`,
      'npm error A complete log of this run can be found in: /tmp/npm-debug.log',
    ].join('\n')
    const result = runStage({ exitCode: 1, stderr })
    assert.equal(result.status, 0, `${conflict}: ${result.stderr}`)
    assert.equal(result.output, 'state=already-staged\n', conflict)
    assert.match(result.stdout, /already staged; no new staging request was created/)
    assert.ok(result.stdout.includes(`npm error 409 Conflict - POST ${CONFLICT_URL}`))
  }
})

test('stage step fails on authentication, network, and unrelated staging errors', () => {
  const cases = [
    ['unauthorized', 7, '', ['npm error code E401', 'npm error 401 Unauthorized - GET https://registry.npmjs.org/-/whoami'].join('\n')],
    ['server error', 1, '', ['npm error code E500', 'npm error 500 Internal Server Error - POST ' + CONFLICT_URL].join('\n')],
    ['registry unreachable', 1, '', 'npm error code EAI_AGAIN\nnpm error network request failed'],
    ['different package', 1, '', ['npm error code E409', 'npm error 409 Conflict - POST https://registry.npmjs.org/-/stage/package/other-package - Cannot stage previously published version "0.1.9"'].join('\n')],
    ['version already published on direct publish endpoint', 1, '', ['npm error code E409', 'npm error 409 Conflict - PUT https://registry.npmjs.org/dsh-ce - Cannot publish over previously published version "0.1.9"'].join('\n')],
    ['different version in conflict', 1, '', ['npm error code E409', `npm error 409 Conflict - POST ${CONFLICT_URL} - Cannot stage previously published version "0.1.8"`].join('\n')],
    ['unrecognized E409 message', 1, '', ['npm error code E409', `npm error 409 Conflict - POST ${CONFLICT_URL} - Version already exists`].join('\n')],
    ['conflict message without npm error code', 1, '', `npm error 409 Conflict - POST ${CONFLICT_URL} - Cannot stage previously published version "${VERSION}"`],
    ['error code without registry conflict line', 1, '', 'npm error code E409\nnpm error something else went wrong'],
  ]

  for (const [name, exitCode, stdout, stderr] of cases) {
    const result = runStage({ exitCode, stdout, stderr })
    assert.equal(result.status, exitCode, `${name}: should propagate npm exit status`)
    assert.equal(result.output, '', `${name}: must not record staged or already-staged state`)
  }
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
