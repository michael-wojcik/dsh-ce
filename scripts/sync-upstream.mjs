#!/usr/bin/env node
// Re-sync vendored CE skills from a checkout while preserving our adapter, and
// regenerate the machine-owned README provenance bullet so it tracks the pin.
// Usage: node scripts/sync-upstream.mjs --from /path/to/compound-engineering --commit SHA [--dry-run]
// --commit is required for a real sync and may be omitted only for a dry run.
import { createHash } from 'node:crypto'
import { cpSync, existsSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const args = process.argv.slice(2)
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined }
const from = opt('--from')
const dryRun = args.includes('--dry-run')
if (!from) { console.error('usage: sync-upstream.mjs --from <CE checkout> --commit <SHA> [--dry-run] (--commit is required unless --dry-run)'); process.exit(2) }

// Validate the commit argument before touching the filesystem. A dry run is a
// read-only preview, so it may omit --commit, but an explicit invalid value is
// still an error. Normalize hex SHAs so metadata and README agree.
const COMMIT_PATTERN = /^[0-9a-f]{7,40}$/i
const rawCommit = opt('--commit')
let commit
if (args.includes('--commit')) {
  if (rawCommit === undefined || !COMMIT_PATTERN.test(rawCommit)) {
    console.error('invalid --commit ' + (rawCommit === undefined ? '(missing value)' : JSON.stringify(rawCommit)) + ': expected 7 to 40 hexadecimal characters')
    process.exit(2)
  }
  commit = rawCommit.toLowerCase()
} else if (!dryRun) {
  console.error('missing required --commit <SHA> for a real sync')
  process.exit(2)
}

const source = join(from, 'skills')
if (!existsSync(source)) { console.error('no skills/ in ' + from); process.exit(2) }

const PROVENANCE_START = '<!-- upstream-provenance:start -->'
const PROVENANCE_END = '<!-- upstream-provenance:end -->'

// Derive the README's owner/name slug from upstream.json.repository. Only
// GitHub HTTPS URLs (optionally git+-prefixed, .git-suffixed, or trailing "/")
// and the git@github.com:owner/name SCP form are supported.
const REPOSITORY_PATTERNS = [
  /^(?:git\+)?https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/i,
  /^git@github\.com:([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?$/i,
]
function repositorySlug(repository) {
  if (typeof repository !== 'string' || repository.trim() === '') throw new Error('repository must be a non-empty GitHub URL')
  const value = repository.trim()
  for (const pattern of REPOSITORY_PATTERNS) {
    const match = pattern.exec(value)
    if (!match) continue
    const owner = match[1]
    const name = match[2]
    if (owner === '.' || owner === '..' || name === '.' || name === '..') break
    return owner + '/' + name
  }
  throw new Error('unsupported repository URL ' + JSON.stringify(repository) + '; expected https://github.com/<owner>/<name> (optionally .git) or git@github.com:<owner>/<name>.git')
}

const withoutCarriageReturn = (line) => (line.endsWith('\r') ? line.slice(0, -1) : line)

// Marker lines delimit the only README region the sync owns. Returns the line
// indexes and the marker's line ending so a rewrite cannot touch surrounding
// prose, including its EOL bytes on a CRLF checkout.
function locateProvenanceBlock(text) {
  const lines = text.split('\n')
  const starts = []
  const ends = []
  lines.forEach((line, index) => {
    const content = withoutCarriageReturn(line)
    if (content === PROVENANCE_START) starts.push(index)
    if (content === PROVENANCE_END) ends.push(index)
  })
  if (starts.length !== 1 || ends.length !== 1) {
    throw new Error('expected exactly one "' + PROVENANCE_START + '" line and one "' + PROVENANCE_END + '" line, found ' + starts.length + ' start and ' + ends.length + ' end')
  }
  if (ends[0] < starts[0]) {
    throw new Error('"' + PROVENANCE_END + '" appears before "' + PROVENANCE_START + '"')
  }
  return { lines, start: starts[0], end: ends[0], eol: lines[starts[0]].endsWith('\r') ? '\r\n' : '\n' }
}

function provenanceLine(repository, shortCommit, skillCount) {
  return '- Upstream: `' + repository + '` at `' + shortCommit + '`, ' + skillCount + ' skills.'
}

function renderProvenanceReadme(text, repository, shortCommit, skillCount) {
  const { lines, start, end, eol } = locateProvenanceBlock(text)
  // split/join on '\n' leaves every untouched line's trailing '\r' in place.
  // The generated bullet gets the start marker's own line terminator.
  const bullet = provenanceLine(repository, shortCommit, skillCount) + (eol === '\r\n' ? '\r' : '')
  return [...lines.slice(0, start + 1), bullet, ...lines.slice(end)].join('\n')
}

const readmePath = join(root, 'README.md')
const metaPath = join(root, 'upstream.json')
let readme
// Validate README and metadata before any write (and for dry runs too) so a
// malformed input aborts with no partial state in skills/, upstream.sha256,
// upstream.json, or README.md.
try {
  readme = readFileSync(readmePath, 'utf8')
} catch (error) {
  console.error('cannot read README.md for provenance update: ' + error.message + '; refusing to sync')
  process.exit(1)
}
try {
  locateProvenanceBlock(readme)
} catch (error) {
  console.error('README provenance markers invalid: ' + error.message + '; refusing to sync')
  process.exit(1)
}

let metadataText
try {
  metadataText = readFileSync(metaPath, 'utf8')
} catch (error) {
  console.error('cannot read upstream.json: ' + error.message + '; refusing to sync')
  process.exit(1)
}
let meta
try {
  meta = JSON.parse(metadataText)
} catch (error) {
  console.error('upstream.json is not valid JSON: ' + error.message + '; refusing to sync')
  process.exit(1)
}
if (meta === null || typeof meta !== 'object' || Array.isArray(meta)) {
  console.error('upstream.json must contain a JSON object; refusing to sync')
  process.exit(1)
}
let repository
try {
  repository = repositorySlug(meta.repository)
} catch (error) {
  console.error('upstream.json repository is invalid: ' + error.message + '; refusing to sync')
  process.exit(1)
}

const dest = join(root, 'skills')
const adapter = 'ce-dsh-host'
const incoming = readdirSync(source).filter((n) => statSync(join(source, n)).isDirectory() || n.endsWith('.md'))
const keep = new Set([...incoming, adapter])

if (!dryRun) {
  for (const name of incoming) {
    if (name === adapter) continue
    rmSync(join(dest, name), { recursive: true, force: true })
    cpSync(join(source, name), join(dest, name), { recursive: true, force: true })
  }
  for (const name of readdirSync(dest)) {
    if (!keep.has(name)) rmSync(join(dest, name), { recursive: true, force: true })
  }
}

const files = []
const walk = (dir, prefix) => {
  for (const name of readdirSync(dir)) {
    if (name === '__pycache__') continue
    const full = join(dir, name)
    const rel = prefix ? prefix + '/' + name : name
    if (statSync(full).isDirectory()) walk(full, rel)
    else if (!rel.startsWith(adapter + '/') && !name.endsWith('.pyc')) files.push(rel)
  }
}
walk(dest, '')
files.sort()
const lines = files.map((rel) => createHash('sha256').update(readFileSync(join(dest, rel))).digest('hex') + '  ' + rel)
const skills = readdirSync(dest).filter((n) => existsSync(join(dest, n, 'SKILL.md')) && n !== adapter).length

if (dryRun) {
  console.log('dry run: ' + incoming.length + ' entries, ' + skills + ' CE skills, adapter preserved')
  process.exit(0)
}
const updatedReadme = renderProvenanceReadme(readme, repository, commit.slice(0, 8), skills)
const nextManifest = lines.join('\n') + '\n'
meta.commit = commit
meta.commitDate = new Date().toISOString().slice(0, 10)
meta.skills = skills
meta.policy = 'skills copied unmodified; only ce-dsh-host is ours'
const nextMeta = JSON.stringify(meta, null, 2) + '\n'
// upstream.json is the workflow's commit-success marker, so write it last: a
// failure writing README.md or upstream.sha256 must not advance metadata.
writeFileSync(readmePath, updatedReadme)
writeFileSync(join(root, 'upstream.sha256'), nextManifest)
writeFileSync(metaPath, nextMeta)
console.log('synced ' + skills + ' CE skills at ' + commit + ' (' + lines.length + ' files)')
