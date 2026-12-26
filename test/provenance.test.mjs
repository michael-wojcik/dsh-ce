import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const START = '<!-- upstream-provenance:start -->'
const END = '<!-- upstream-provenance:end -->'
const UPSTREAM_REPO = 'EveryInc/compound-engineering-plugin'
const ADAPTER = 'ce-dsh-host'
const FULL_SHA = 'abcdef0123456789abcdef0123456789abcdef01'
const SHORT_SHA = FULL_SHA.slice(0, 8)

const STALE_LINES = [
  '- Upstream: `EveryInc/compound-engineering-plugin` at `deadbeef` (upstream main, 99 commits after CE v0.0.1), 99 skills.',
  '- stale second line inside the marked block',
]

const OLD_UPSTREAM = {
  repository: 'https://github.com/EveryInc/compound-engineering-plugin',
  commit: '1111111111111111111111111111111111111111',
  commitDate: '2020-01-01',
  skills: 1,
  policy: 'old policy text',
  adapter: 'dsh/skills/ce-dsh-host (fork), made standalone',
}

const ADAPTER_SKILL = '---\nname: ce-dsh-host\n---\nour adapter must survive\n'

function expectedLine(shortCommit, skillCount) {
  return '- Upstream: `' + UPSTREAM_REPO + '` at `' + shortCommit + '`, ' + skillCount + ' skills.'
}

function fixtureReadme(blockLines = STALE_LINES) {
  return [
    '# Fixture README',
    '',
    'Intro prose stays untouched.',
    '',
    '## Provenance and sync',
    '',
    START,
    ...blockLines,
    END,
    '- following bullet stays',
    '',
    'Footer prose stays untouched.',
    '',
  ].join('\n')
}

function writeTree(base, files) {
  for (const [rel, content] of Object.entries(files)) {
    const target = join(base, rel)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, content)
  }
}

function snapshotTree(base) {
  const snapshot = {}
  const walk = (dir, prefix) => {
    for (const name of readdirSync(dir).sort()) {
      const full = join(dir, name)
      const rel = prefix ? prefix + '/' + name : name
      if (statSync(full).isDirectory()) walk(full, rel)
      else snapshot[rel] = readFileSync(full, 'utf8')
    }
  }
  walk(base, '')
  return snapshot
}

function makeFixture(t, readme = fixtureReadme()) {
  const temp = mkdtempSync(join(tmpdir(), 'dsh-ce-provenance-'))
  t.after(() => rmSync(temp, { recursive: true, force: true }))
  const repo = join(temp, 'repo')
  const upstream = join(temp, 'upstream')
  writeTree(repo, {
    'scripts/sync-upstream.mjs': readFileSync(join(root, 'scripts', 'sync-upstream.mjs'), 'utf8'),
    'README.md': readme,
    'upstream.json': JSON.stringify(OLD_UPSTREAM, null, 2) + '\n',
    'upstream.sha256': 'stale-hash  afg/SKILL.md\n',
    'skills/afg/SKILL.md': 'stale afg\n',
    'skills/afg/references/old.md': 'stale reference\n',
    'skills/obsolete/SKILL.md': 'removed upstream\n',
    ['skills/' + ADAPTER + '/SKILL.md']: ADAPTER_SKILL,
    ['skills/' + ADAPTER + '/references/adapter.md']: 'adapter reference\n',
  })
  writeTree(upstream, {
    'skills/afg/SKILL.md': 'fake upstream afg\n',
    'skills/afg/references/answers.md': 'fake upstream answer\n',
    'skills/ce-plan/SKILL.md': 'fake upstream ce-plan\n',
    ['skills/' + ADAPTER + '/SKILL.md']: 'upstream adapter must not overwrite ours\n',
  })
  return {
    repo,
    upstream,
    readmePath: join(repo, 'README.md'),
    script: join(repo, 'scripts', 'sync-upstream.mjs'),
  }
}

function runSync(fixture, extraArgs = []) {
  return spawnSync(process.execPath, [fixture.script, '--from', fixture.upstream, '--commit', FULL_SHA, ...extraArgs], { encoding: 'utf8' })
}

test('README generated provenance matches upstream.json pin and skill count', () => {
  const readme = readFileSync(join(root, 'README.md'), 'utf8')
  const upstream = JSON.parse(readFileSync(join(root, 'upstream.json'), 'utf8'))
  const lines = readme.split('\n')
  const starts = lines.flatMap((line, index) => (line === START ? [index] : []))
  const ends = lines.flatMap((line, index) => (line === END ? [index] : []))
  assert.equal(starts.length, 1, 'README should have exactly one upstream-provenance:start marker')
  assert.equal(ends.length, 1, 'README should have exactly one upstream-provenance:end marker')
  assert.ok(starts[0] < ends[0], 'start marker should precede end marker')
  assert.deepEqual(
    lines.slice(starts[0] + 1, ends[0]),
    [expectedLine(upstream.commit.slice(0, 8), upstream.skills)],
    'README provenance drifted from upstream.json; run scripts/sync-upstream.mjs to regenerate it',
  )
  const skillDirectories = readdirSync(join(root, 'skills')).filter((name) => existsSync(join(root, 'skills', name, 'SKILL.md')) && name !== ADAPTER)
  assert.equal(skillDirectories.length, upstream.skills, 'upstream.json skills count should match vendored skill directories')
})

test('README points to the provenance section and documents provenance regeneration', () => {
  const readme = readFileSync(join(root, 'README.md'), 'utf8')
  const everythingRow = readme.split('\n').find((line) => line.startsWith('| **Everything else** |'))
  assert.ok(everythingRow, 'README should keep the Everything else pillar row')
  assert.match(everythingRow, /\[Provenance and sync\]\(#provenance-and-sync\)/)
  assert.doesNotMatch(everythingRow, /`[0-9a-f]{7,40}`/, 'the pillar row must not hardcode a commit SHA')

  assert.match(readme, /regenerates `upstream\.sha256`, and updates `upstream\.json` and the generated README provenance/)
  assert.doesNotMatch(readme, /b36a974c|10 commits after CE v3\.41\.0/, 'stale provenance text should be gone')
})

test('sync regenerates README provenance and metadata while preserving the adapter', (t) => {
  const fixture = makeFixture(t)
  const result = runSync(fixture)
  assert.equal(result.status, 0, result.stderr)

  assert.equal(
    readFileSync(fixture.readmePath, 'utf8'),
    fixtureReadme([expectedLine(SHORT_SHA, 2)]),
    'only the marked provenance block should be rewritten, collapsing it to one generated bullet',
  )

  assert.equal(readFileSync(join(fixture.repo, 'skills', 'afg', 'SKILL.md'), 'utf8'), 'fake upstream afg\n')
  assert.equal(readFileSync(join(fixture.repo, 'skills', 'afg', 'references', 'answers.md'), 'utf8'), 'fake upstream answer\n')
  assert.equal(readFileSync(join(fixture.repo, 'skills', 'ce-plan', 'SKILL.md'), 'utf8'), 'fake upstream ce-plan\n')
  assert.equal(existsSync(join(fixture.repo, 'skills', 'afg', 'references', 'old.md')), false, 'stale files from replaced skills should be removed')
  assert.equal(existsSync(join(fixture.repo, 'skills', 'obsolete')), false, 'skills deleted upstream should be removed')
  assert.equal(readFileSync(join(fixture.repo, 'skills', ADAPTER, 'SKILL.md'), 'utf8'), ADAPTER_SKILL, 'adapter must be preserved')
  assert.equal(readFileSync(join(fixture.repo, 'skills', ADAPTER, 'references', 'adapter.md'), 'utf8'), 'adapter reference\n')

  const meta = JSON.parse(readFileSync(join(fixture.repo, 'upstream.json'), 'utf8'))
  assert.deepEqual(meta, {
    repository: OLD_UPSTREAM.repository,
    commit: FULL_SHA,
    commitDate: new Date().toISOString().slice(0, 10),
    skills: 2,
    policy: 'skills copied unmodified; only ce-dsh-host is ours',
    adapter: OLD_UPSTREAM.adapter,
  })

  const vendored = {
    'afg/SKILL.md': 'fake upstream afg\n',
    'afg/references/answers.md': 'fake upstream answer\n',
    'ce-plan/SKILL.md': 'fake upstream ce-plan\n',
  }
  const manifest = Object.keys(vendored).sort()
    .map((rel) => createHash('sha256').update(vendored[rel]).digest('hex') + '  ' + rel)
    .join('\n') + '\n'
  const writtenManifest = readFileSync(join(fixture.repo, 'upstream.sha256'), 'utf8')
  assert.equal(writtenManifest, manifest)
  assert.doesNotMatch(writtenManifest, /ce-dsh-host/, 'adapter must stay outside the upstream manifest')
})

test('dry run reports without writing README provenance, skills, or metadata', (t) => {
  const fixture = makeFixture(t)
  const before = snapshotTree(fixture.repo)
  const result = runSync(fixture, ['--dry-run'])
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /dry run: 3 entries, 2 CE skills, adapter preserved/)
  assert.deepEqual(snapshotTree(fixture.repo), before)
})

const MALFORMED_READMES = {
  'missing both markers': '# Fixture README\n\n- Upstream: `EveryInc/compound-engineering-plugin` at `deadbeef`, 99 skills.\n',
  'missing end marker': '# Fixture README\n\n' + START + '\n' + STALE_LINES[0] + '\n',
  'missing start marker': '# Fixture README\n\n' + STALE_LINES[0] + '\n' + END + '\n',
  'duplicated start marker': '# Fixture README\n\n' + START + '\n' + START + '\n' + STALE_LINES[0] + '\n' + END + '\n',
  'duplicated end marker': '# Fixture README\n\n' + START + '\n' + STALE_LINES[0] + '\n' + END + '\n' + END + '\n',
  'duplicated marker pair': fixtureReadme() + '\n' + fixtureReadme(),
  'end marker before start marker': '# Fixture README\n\n' + END + '\n' + STALE_LINES[0] + '\n' + START + '\n',
  'markers not on their own lines': '# Fixture README\n\nbefore ' + START + ' ' + STALE_LINES[0] + ' ' + END + ' after\n',
}

test('missing README aborts the sync before touching skills or metadata', (t) => {
  const fixture = makeFixture(t)
  rmSync(fixture.readmePath)
  const before = snapshotTree(fixture.repo)
  const result = runSync(fixture)
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /cannot read README\.md for provenance update: .*; refusing to sync/)
  assert.equal(result.stdout, '')
  assert.deepEqual(snapshotTree(fixture.repo), before)
})

test('malformed or missing provenance markers abort the sync before touching any file', (t) => {
  for (const [label, readme] of Object.entries(MALFORMED_READMES)) {
    const fixture = makeFixture(t, readme)
    const before = snapshotTree(fixture.repo)
    const result = runSync(fixture)
    assert.notEqual(result.status, 0, label + ': sync should fail')
    assert.match(result.stderr, /README provenance markers invalid/, label)
    assert.match(result.stderr, /upstream-provenance:/, label + ': error should name the markers')
    assert.equal(result.stdout, '', label + ': failed sync should not report success')
    assert.deepEqual(snapshotTree(fixture.repo), before, label + ': failed sync must leave every file untouched')
  }
})
