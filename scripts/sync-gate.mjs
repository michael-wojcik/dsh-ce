#!/usr/bin/env node
// Non-downgrade gate for the automated upstream sync.
// Pure decision logic: the workflow fetches the GitHub compare status and passes it in.
// Usage: node scripts/sync-gate.mjs --current <40-hex> --candidate <40-hex> --status <ahead|identical|behind|diverged>
// stdout: exactly one token: proceed | skip (exit 0) or refuse (exit 1); exit 2 = usage error
import { pathToFileURL } from 'node:url'

const SHA_RE = /^[0-9a-f]{40}$/i

export function decideSync({ current, candidate, status }) {
  if (typeof current !== 'string' || typeof candidate !== 'string' || !SHA_RE.test(current) || !SHA_RE.test(candidate)) {
    return { decision: 'refuse', reason: 'invalid-sha', message: 'current and candidate must be 40-character hexadecimal commit SHAs' }
  }
  if (current.toLowerCase() === candidate.toLowerCase()) {
    return { decision: 'skip', reason: 'already-synced', message: 'already synced to ' + candidate }
  }
  switch (status) {
    case 'ahead':
      return { decision: 'proceed', reason: 'candidate-ahead', message: 'candidate ' + candidate + ' is ahead of pinned ' + current + '; safe to upgrade' }
    case 'identical':
      return { decision: 'skip', reason: 'already-synced', message: 'compare status is identical for ' + current + ' and ' + candidate + '; nothing to sync' }
    case 'behind':
      return { decision: 'skip', reason: 'pin-ahead', message: 'pinned ' + current + ' is ahead of candidate ' + candidate + '; refusing to move vendored skills backwards' }
    case 'diverged':
      return { decision: 'refuse', reason: 'diverged', message: 'candidate ' + candidate + ' has diverged from pinned ' + current + '; manual review required' }
    default:
      return { decision: 'refuse', reason: 'unknown-status', message: 'unexpected compare status ' + JSON.stringify(status ?? null) + '; refusing to sync' }
  }
}

function main(argv) {
  const args = argv.slice(2)
  const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined }
  const current = opt('--current')
  const candidate = opt('--candidate')
  const status = opt('--status')
  if (!current || !candidate) {
    console.error('usage: sync-gate.mjs --current <sha> --candidate <sha> --status <ahead|identical|behind|diverged>')
    return 2
  }
  const result = decideSync({ current, candidate, status })
  console.log(result.decision)
  console.error(result.message)
  return result.decision === 'refuse' ? 1 : 0
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv)
}
