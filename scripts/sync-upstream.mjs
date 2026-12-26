#!/usr/bin/env node
// Re-sync vendored CE skills from a checkout while preserving our adapter, and
// regenerate the machine-owned README provenance bullet so it tracks the pin.
// Usage: node scripts/sync-upstream.mjs --from /path/to/compound-engineering [--commit SHA] [--dry-run]
import { createHash } from 'node:crypto'
import { cpSync, existsSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const args = process.argv.slice(2)
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined }
const from = opt('--from')
const commit = opt('--commit') ?? 'unknown'
const dryRun = args.includes('--dry-run')
if (!from) { console.error('usage: sync-upstream.mjs --from <CE checkout> [--commit SHA] [--dry-run]'); process.exit(2) }
const source = join(from, 'skills')
if (!existsSync(source)) { console.error('no skills/ in ' + from); process.exit(2) }

const PROVENANCE_START = '<!-- upstream-provenance:start -->'
const PROVENANCE_END = '<!-- upstream-provenance:end -->'
const UPSTREAM_REPO = 'EveryInc/compound-engineering-plugin'

// Marker lines delimit the only README region the sync owns. Returns the line
// indexes so a rewrite cannot touch surrounding prose.
function locateProvenanceBlock(text) {
  const lines = text.split('\n')
  const starts = []
  const ends = []
  lines.forEach((line, index) => {
    if (line === PROVENANCE_START) starts.push(index)
    if (line === PROVENANCE_END) ends.push(index)
  })
  if (starts.length !== 1 || ends.length !== 1) {
    throw new Error('expected exactly one "' + PROVENANCE_START + '" line and one "' + PROVENANCE_END + '" line, found ' + starts.length + ' start and ' + ends.length + ' end')
  }
  if (ends[0] < starts[0]) {
    throw new Error('"' + PROVENANCE_END + '" appears before "' + PROVENANCE_START + '"')
  }
  return { lines, start: starts[0], end: ends[0] }
}

function provenanceLine(shortCommit, skillCount) {
  return '- Upstream: `' + UPSTREAM_REPO + '` at `' + shortCommit + '`, ' + skillCount + ' skills.'
}

function renderProvenanceReadme(text, shortCommit, skillCount) {
  const { lines, start, end } = locateProvenanceBlock(text)
  return [...lines.slice(0, start + 1), provenanceLine(shortCommit, skillCount), ...lines.slice(end)].join('\n')
}

const readmePath = join(root, 'README.md')
let readme
if (!dryRun) {
  // Validate the marker pair before any write so a malformed README aborts the
  // whole sync with no partial state in skills/, upstream.sha256, or upstream.json.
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
const updatedReadme = renderProvenanceReadme(readme, commit.slice(0, 8), skills)
const nextManifest = lines.join('\n') + '\n'
const meta = JSON.parse(readFileSync(join(root, 'upstream.json'), 'utf8'))
meta.commit = commit
meta.commitDate = new Date().toISOString().slice(0, 10)
meta.skills = skills
meta.policy = 'skills copied unmodified; only ce-dsh-host is ours'
const nextMeta = JSON.stringify(meta, null, 2) + '\n'
writeFileSync(join(root, 'upstream.sha256'), nextManifest)
writeFileSync(join(root, 'upstream.json'), nextMeta)
writeFileSync(readmePath, updatedReadme)
console.log('synced ' + skills + ' CE skills at ' + commit + ' (' + lines.length + ' files)')
