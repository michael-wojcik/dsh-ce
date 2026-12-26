import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const START = '<!-- upstream-provenance:start -->'
const END = '<!-- upstream-provenance:end -->'
const ADAPTER = 'ce-dsh-host'
const FULL_SHA = 'abcdef0123456789abcdef0123456789abcdef01'
const SHORT_SHA = FULL_SHA.slice(0, 8)

const STALE_LINES = [
  '- Upstream: `Old-Org/old-upstream` at `deadbeef` (upstream main, 99 commits after CE v0.0.1), 99 skills.',
  '- stale second line inside the marked block',
]

// The fixture repository deliberately differs from the real project pin so the
// expected README slug can only pass when it is derived from metadata.
const OLD_UPSTREAM = {
  repository: 'https://github.com/Fixture-Org/fixture-upstream.git',
  commit: '1111111111111111111111111111111111111111',
  commitDate: '2020-01-01',
  skills: 1,
  policy: 'old policy text',
  adapter: 'dsh/skills/ce-dsh-host (fork), made standalone',
}

const ADAPTER_SKILL = '---\nname: ce-dsh-host\n---\nour adapter must survive\n'

// Minimal independent derivation used only to state expected README text.
function httpsRepositorySlug(repository) {
  return new URL(repository).pathname.replace(/^\/+|\/+$/g, '').replace(/\.git$/, '')
}

const FIXTURE_SLUG = httpsRepositorySlug(OLD_UPSTREAM.repository)

function expectedLine(shortCommit, skillCount, slug = FIXTURE_SLUG) {
  return '- Upstream: `' + slug + '` at `' + shortCommit + '`, ' + skillCount + ' skills.'
}

function fixtureReadme(blockLines = STALE_LINES, eol = '\n') {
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
  ].join(eol)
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

function makeFixture(t, { readme = fixtureReadme(), metadata = OLD_UPSTREAM, metadataText = JSON.stringify(metadata, null, 2) + '\n' } = {}) {
  const temp = mkdtempSync(join(tmpdir(), 'dsh-ce-provenance-'))
  t.after(() => rmSync(temp, { recursive: true, force: true }))
  const repo = join(temp, 'repo')
  const upstream = join(temp, 'upstream')
  writeTree(repo, {
    'scripts/sync-upstream.mjs': readFileSync(join(root, 'scripts', 'sync-upstream.mjs'), 'utf8'),
    'README.md': readme,
    'upstream.json': metadataText,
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
    metaPath: join(repo, 'upstream.json'),
    manifestPath: join(repo, 'upstream.sha256'),
    script: join(repo, 'scripts', 'sync-upstream.mjs'),
  }
}

function runSync(fixture, { commit = FULL_SHA, extraArgs = [] } = {}) {
  const args = [fixture.script, '--from', fixture.upstream, ...extraArgs]
  if (commit !== null) args.push('--commit', commit)
  return spawnSync(process.execPath, args, { encoding: 'utf8' })
}

const SYNC_MODES = [
  ['real sync', {}],
  ['dry run', { commit: null, extraArgs: ['--dry-run'] }],
]

test('README generated provenance matches upstream.json pin and skill count', () => {
  const readme = readFileSync(join(root, 'README.md'), 'utf8')
  const upstream = JSON.parse(readFileSync(join(root, 'upstream.json'), 'utf8'))
  // Normalize trailing CRs so the drift check also passes on a CRLF working tree.
  const lines = readme.split('\n').map((line) => (line.endsWith('\r') ? line.slice(0, -1) : line))
  const starts = lines.flatMap((line, index) => (line === START ? [index] : []))
  const ends = lines.flatMap((line, index) => (line === END ? [index] : []))
  assert.equal(starts.length, 1, 'README should have exactly one upstream-provenance:start marker')
  assert.equal(ends.length, 1, 'README should have exactly one upstream-provenance:end marker')
  assert.ok(starts[0] < ends[0], 'start marker should precede end marker')
  assert.deepEqual(
    lines.slice(starts[0] + 1, ends[0]),
    [expectedLine(upstream.commit.slice(0, 8), upstream.skills, httpsRepositorySlug(upstream.repository))],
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
  const beforeDate = new Date().toISOString().slice(0, 10)
  const result = runSync(fixture)
  const afterDate = new Date().toISOString().slice(0, 10)
  assert.equal(result.status, 0, result.stderr)

  assert.equal(
    readFileSync(fixture.readmePath, 'utf8'),
    fixtureReadme([expectedLine(SHORT_SHA, 2)]),
    'only the marked provenance block should be rewritten, collapsing it to one generated bullet using the metadata repository slug',
  )

  assert.equal(readFileSync(join(fixture.repo, 'skills', 'afg', 'SKILL.md'), 'utf8'), 'fake upstream afg\n')
  assert.equal(readFileSync(join(fixture.repo, 'skills', 'afg', 'references', 'answers.md'), 'utf8'), 'fake upstream answer\n')
  assert.equal(readFileSync(join(fixture.repo, 'skills', 'ce-plan', 'SKILL.md'), 'utf8'), 'fake upstream ce-plan\n')
  assert.equal(existsSync(join(fixture.repo, 'skills', 'afg', 'references', 'old.md')), false, 'stale files from replaced skills should be removed')
  assert.equal(existsSync(join(fixture.repo, 'skills', 'obsolete')), false, 'skills deleted upstream should be removed')
  assert.equal(readFileSync(join(fixture.repo, 'skills', ADAPTER, 'SKILL.md'), 'utf8'), ADAPTER_SKILL, 'adapter must be preserved')
  assert.equal(readFileSync(join(fixture.repo, 'skills', ADAPTER, 'references', 'adapter.md'), 'utf8'), 'adapter reference\n')

  const meta = JSON.parse(readFileSync(fixture.metaPath, 'utf8'))
  assert.deepEqual(meta, {
    repository: OLD_UPSTREAM.repository,
    commit: FULL_SHA,
    commitDate: meta.commitDate,
    skills: 2,
    policy: 'skills copied unmodified; only ce-dsh-host is ours',
    adapter: OLD_UPSTREAM.adapter,
  })
  assert.match(meta.commitDate, /^\d{4}-\d{2}-\d{2}$/)
  assert.ok(
    meta.commitDate === beforeDate || meta.commitDate === afterDate,
    'commitDate ' + meta.commitDate + ' should be the UTC date observed before (' + beforeDate + ') or after (' + afterDate + ') the sync subprocess',
  )

  const vendored = {
    'afg/SKILL.md': 'fake upstream afg\n',
    'afg/references/answers.md': 'fake upstream answer\n',
    'ce-plan/SKILL.md': 'fake upstream ce-plan\n',
  }
  const manifest = Object.keys(vendored).sort()
    .map((rel) => createHash('sha256').update(vendored[rel]).digest('hex') + '  ' + rel)
    .join('\n') + '\n'
  const writtenManifest = readFileSync(fixture.manifestPath, 'utf8')
  assert.equal(writtenManifest, manifest)
  assert.doesNotMatch(writtenManifest, /ce-dsh-host/, 'adapter must stay outside the upstream manifest')
})

test('uppercase hexadecimal --commit is accepted and normalized to lowercase', (t) => {
  const fixture = makeFixture(t)
  const result = runSync(fixture, { commit: FULL_SHA.toUpperCase() })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(readFileSync(fixture.readmePath, 'utf8'), fixtureReadme([expectedLine(SHORT_SHA, 2)]))
  const meta = JSON.parse(readFileSync(fixture.metaPath, 'utf8'))
  assert.equal(meta.commit, FULL_SHA)
})

test('repository slug is derived from upstream.json for supported GitHub URL forms', (t) => {
  const forms = [
    'https://github.com/Fixture-Org/fixture-upstream',
    'https://github.com/Fixture-Org/fixture-upstream/',
    'https://github.com/Fixture-Org/fixture-upstream.git',
    'git+https://github.com/Fixture-Org/fixture-upstream.git',
    'git@github.com:Fixture-Org/fixture-upstream.git',
  ]
  for (const repository of forms) {
    const fixture = makeFixture(t, { metadata: { ...OLD_UPSTREAM, repository } })
    const result = runSync(fixture)
    assert.equal(result.status, 0, repository + ': ' + result.stderr)
    assert.equal(
      readFileSync(fixture.readmePath, 'utf8'),
      fixtureReadme([expectedLine(SHORT_SHA, 2)]),
      repository + ': README should use the owner/name slug derived from metadata',
    )
    assert.equal(JSON.parse(readFileSync(fixture.metaPath, 'utf8')).repository, repository, 'metadata keeps the configured repository value')
  }
})

test('CRLF README markers are recognized and surrounding bytes keep CRLF line endings', (t) => {
  const fixture = makeFixture(t, { readme: fixtureReadme(STALE_LINES, '\r\n') })
  const before = readFileSync(fixture.readmePath, 'utf8')
  assert.ok(before.includes(START + '\r\n'), 'fixture should carry CRLF marker lines')
  const result = runSync(fixture)
  assert.equal(result.status, 0, result.stderr)
  const actual = readFileSync(fixture.readmePath)
  const expected = Buffer.from(fixtureReadme([expectedLine(SHORT_SHA, 2)], '\r\n'))
  assert.deepEqual(actual, expected, 'outside-marker bytes and the generated bullet should all use CRLF')
  assert.equal(actual.toString('utf8').replaceAll('\r\n', '').includes('\n'), false, 'rewritten README must not introduce bare LF line endings')
})

test('dry run with omitted or valid --commit reports without writing any file', (t) => {
  for (const commit of [null, FULL_SHA]) {
    const fixture = makeFixture(t)
    const before = snapshotTree(fixture.repo)
    const result = runSync(fixture, { commit, extraArgs: ['--dry-run'] })
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, /dry run: 3 entries, 2 CE skills, adapter preserved/)
    assert.deepEqual(snapshotTree(fixture.repo), before)
  }
})

test('real sync rejects missing, empty, or invalid --commit before mutating any file', (t) => {
  const invalid = /invalid --commit .*: expected 7 to 40 hexadecimal characters/
  const cases = [
    ['omitted --commit', null, /missing required --commit <SHA> for a real sync/],
    ['empty --commit', '', invalid],
    ['non-hex --commit', 'deadbeefzz', invalid],
    ['literal unknown commit', 'unknown', invalid],
    ['too-short hex --commit', 'abc123', invalid],
    ['too-long hex --commit', 'a'.repeat(41), invalid],
    ['whitespace-padded --commit', ' ' + FULL_SHA + ' ', invalid],
  ]
  for (const [label, commit, pattern] of cases) {
    const fixture = makeFixture(t)
    const before = snapshotTree(fixture.repo)
    const result = runSync(fixture, { commit })
    assert.notEqual(result.status, 0, label + ': sync should fail')
    assert.equal(result.stdout, '', label + ': failed sync should not report success')
    assert.match(result.stderr, pattern, label)
    assert.deepEqual(snapshotTree(fixture.repo), before, label + ': rejected sync must leave every file untouched')
  }
})

test('dry run rejects an explicitly invalid --commit and stays read-only', (t) => {
  for (const commit of ['', 'deadbeefzz', 'unknown', 'abc123', 'a'.repeat(41), ' ' + FULL_SHA + ' ']) {
    const fixture = makeFixture(t)
    const before = snapshotTree(fixture.repo)
    const result = runSync(fixture, { commit, extraArgs: ['--dry-run'] })
    assert.notEqual(result.status, 0, JSON.stringify(commit) + ': dry run should reject an explicit invalid commit')
    assert.equal(result.stdout, '')
    assert.match(result.stderr, /invalid --commit .*: expected 7 to 40 hexadecimal characters/)
    assert.deepEqual(snapshotTree(fixture.repo), before, JSON.stringify(commit) + ': rejected dry run must be read-only')
  }
})

const MALFORMED_READMES = {
  'missing both markers': '# Fixture README\n\n- Upstream: `Old-Org/old-upstream` at `deadbeef`, 99 skills.\n',
  'missing end marker': '# Fixture README\n\n' + START + '\n' + STALE_LINES[0] + '\n',
  'missing start marker': '# Fixture README\n\n' + STALE_LINES[0] + '\n' + END + '\n',
  'duplicated start marker': '# Fixture README\n\n' + START + '\n' + START + '\n' + STALE_LINES[0] + '\n' + END + '\n',
  'duplicated end marker': '# Fixture README\n\n' + START + '\n' + STALE_LINES[0] + '\n' + END + '\n' + END + '\n',
  'duplicated marker pair': fixtureReadme() + '\n' + fixtureReadme(),
  'end marker before start marker': '# Fixture README\n\n' + END + '\n' + STALE_LINES[0] + '\n' + START + '\n',
  'markers not on their own lines': '# Fixture README\n\nbefore ' + START + ' ' + STALE_LINES[0] + ' ' + END + ' after\n',
  'missing end marker with CRLF': ['# Fixture README', '', START, STALE_LINES[0], ''].join('\r\n'),
  'duplicated start marker with CRLF': ['# Fixture README', '', START, START, STALE_LINES[0], END, ''].join('\r\n'),
}

test('missing README aborts real sync and dry run before touching skills or metadata', (t) => {
  for (const [mode, options] of SYNC_MODES) {
    const fixture = makeFixture(t)
    rmSync(fixture.readmePath)
    const before = snapshotTree(fixture.repo)
    const result = runSync(fixture, options)
    assert.notEqual(result.status, 0, mode)
    assert.match(result.stderr, /cannot read README\.md for provenance update: .*; refusing to sync/, mode)
    assert.equal(result.stdout, '', mode)
    assert.deepEqual(snapshotTree(fixture.repo), before, mode + ': missing README must leave every file untouched')
  }
})

test('malformed or missing provenance markers abort real sync and dry run before touching any file', (t) => {
  for (const [label, readme] of Object.entries(MALFORMED_READMES)) {
    for (const [mode, options] of SYNC_MODES) {
      const caseName = label + ' (' + mode + ')'
      const fixture = makeFixture(t, { readme })
      const before = snapshotTree(fixture.repo)
      const result = runSync(fixture, options)
      assert.notEqual(result.status, 0, caseName + ': sync should fail')
      assert.match(result.stderr, /README provenance markers invalid/, caseName)
      assert.match(result.stderr, /upstream-provenance:/, caseName + ': error should name the markers')
      assert.equal(result.stdout, '', caseName + ': failed sync should not report success')
      assert.deepEqual(snapshotTree(fixture.repo), before, caseName + ': failed sync must leave every file untouched')
    }
  }
})

test('missing or malformed upstream.json aborts real sync and dry run before any mutation', (t) => {
  const cases = [
    ['missing upstream.json', null, /cannot read upstream\.json: .*; refusing to sync/],
    ['invalid JSON', '{"repository": ', /upstream\.json is not valid JSON: .*; refusing to sync/],
    ['JSON null', 'null\n', /upstream\.json must contain a JSON object; refusing to sync/],
    ['JSON array', '[]\n', /upstream\.json must contain a JSON object; refusing to sync/],
    ['JSON string', '"https://github.com/Fixture-Org/fixture-upstream"\n', /upstream\.json must contain a JSON object; refusing to sync/],
  ]
  for (const [label, metadataText, pattern] of cases) {
    for (const [mode, options] of SYNC_MODES) {
      const caseName = label + ' (' + mode + ')'
      const fixture = makeFixture(t, metadataText === null ? {} : { metadataText })
      if (metadataText === null) rmSync(fixture.metaPath)
      const before = snapshotTree(fixture.repo)
      const result = runSync(fixture, options)
      assert.notEqual(result.status, 0, caseName + ': sync should fail')
      assert.equal(result.stdout, '', caseName + ': failed sync should not report success')
      assert.match(result.stderr, pattern, caseName)
      assert.deepEqual(snapshotTree(fixture.repo), before, caseName + ': metadata validation must precede any skill copy or write')
    }
  }
})

test('unsupported upstream.json repositories abort real sync and dry run before any mutation', (t) => {
  const cases = [
    ['not a URL', 'not-a-url'],
    ['non-GitHub host', 'https://gitlab.com/Fixture-Org/fixture-upstream'],
    ['missing repository name', 'https://github.com/Fixture-Org'],
    ['extra path segments', 'https://github.com/Fixture-Org/fixture-upstream/tree/main'],
    ['dot-dot owner', 'https://github.com/../fixture-upstream'],
    ['HTTP instead of HTTPS', 'http://github.com/Fixture-Org/fixture-upstream'],
    ['empty repository', ''],
    ['non-string repository', 42],
    ['missing repository field', undefined],
  ]
  for (const [label, repository] of cases) {
    for (const [mode, options] of SYNC_MODES) {
      const caseName = label + ' (' + mode + ')'
      const fixture = makeFixture(t, { metadata: { ...OLD_UPSTREAM, repository } })
      const before = snapshotTree(fixture.repo)
      const result = runSync(fixture, options)
      assert.notEqual(result.status, 0, caseName + ': sync should fail')
      assert.equal(result.stdout, '', caseName + ': failed sync should not report success')
      assert.match(result.stderr, /upstream\.json repository is invalid: .*; refusing to sync/, caseName)
      assert.deepEqual(snapshotTree(fixture.repo), before, caseName + ': invalid repository must leave every file untouched')
    }
  }
})

test('a README write failure leaves upstream.json and upstream.sha256 unadvanced', {
  skip: typeof process.getuid === 'function' && process.getuid() === 0 ? 'root ignores read-only file permissions' : false,
}, (t) => {
  const fixture = makeFixture(t)
  chmodSync(fixture.readmePath, 0o444)
  t.after(() => {
    try { chmodSync(fixture.readmePath, 0o644) } catch { /* cleanup tolerates an already-removed fixture */ }
  })
  const beforeReadme = readFileSync(fixture.readmePath)
  const beforeMeta = readFileSync(fixture.metaPath, 'utf8')
  const beforeManifest = readFileSync(fixture.manifestPath, 'utf8')
  const result = runSync(fixture)
  assert.notEqual(result.status, 0, 'sync should fail when README.md cannot be written')
  assert.equal(result.stdout, '', 'failed sync should not report success')
  assert.deepEqual(readFileSync(fixture.readmePath), beforeReadme, 'README should be unchanged after a failed write')
  assert.equal(readFileSync(fixture.metaPath, 'utf8'), beforeMeta, 'upstream.json is the last success marker and must not advance')
  assert.equal(readFileSync(fixture.manifestPath, 'utf8'), beforeManifest, 'upstream.sha256 is written after README and must not advance either')
  assert.equal(JSON.parse(readFileSync(fixture.metaPath, 'utf8')).commit, OLD_UPSTREAM.commit)
})
