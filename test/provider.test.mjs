import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))

function hostModules() {
  const candidates = [
    process.env.DSH_RUNTIME,
    join(homedir(), '.dsh', 'profiles', 'node_modules'),
  ].filter(Boolean)
  for (const dir of candidates) {
    if (existsSync(join(dir, '@deepseek-ai', 'cordis')) && existsSync(join(dir, '@deepseek-ai', 'dsh-skill'))) return dir
  }
  return undefined
}

const host = hostModules()
const skip = host ? false : 'no DSH host found; set DSH_RUNTIME'

async function boot(plugin) {
  const { Context } = await import(pathToFileURL(join(host, '@deepseek-ai', 'cordis', 'lib', 'index.js')).href)
  const { SkillRegistry } = await import(pathToFileURL(join(host, '@deepseek-ai', 'dsh-skill', 'lib', 'index.js')).href)
  const app = new Context()
  app.plugin(SkillRegistry)
  await app.start?.()
  const mounted = app.plugin(plugin)
  if (mounted && typeof mounted.then === 'function') await mounted
  return { app, mounted }
}

test('serves 40 skills (39 upstream + adapter)', { skip }, async () => {
  const plugin = await import(pathToFileURL(join(root, 'lib', 'index.js')).href)
  const { app } = await boot(plugin)
  const names = (await app.skills.list()).map((s) => s.name)
  assert.equal(names.length, 40, 'expected 40, got ' + names.length)
  assert.ok(names.includes('ce-dsh-host'), 'adapter missing')
  assert.ok(names.includes('ce-plan'), 'ce-plan missing')
  assert.ok(names.includes('afg'), 'afg missing')
})

test('honours CE manual-only flags', { skip }, async () => {
  const plugin = await import(pathToFileURL(join(root, 'lib', 'index.js')).href)
  const { app } = await boot(plugin)
  const all = await app.skills.list()
  const byName = Object.fromEntries(all.map((s) => [s.name, s]))
  const manual = all.filter((s) => s.invocation.modelInvocable === false)
  assert.equal(manual.length, 8, 'expected 8 manual-only, got ' + manual.length)
  assert.deepEqual(
    manual.map((s) => s.name).sort(),
    ['ce-dogfood', 'ce-help', 'ce-polish', 'ce-product-pulse', 'ce-promote', 'ce-retune', 'ce-test-xcode', 'wtf'],
    'manual-only set changed',
  )
  // Upstream v3.41.0 dropped disable-model-invocation from ce-sweep; afg ships with no disable flag.
  assert.equal(byName['ce-sweep'].invocation.modelInvocable, true, 'ce-sweep should be model-invocable')
  assert.equal(byName['ce-sweep'].invocation.userInvocable, true, 'ce-sweep should stay user-invocable')
  assert.equal(byName['afg'].invocation.modelInvocable, true, 'afg is shipped model-invocable by upstream')
  assert.equal(byName['afg'].invocation.userInvocable, true, 'afg should be user-invocable')
  assert.equal(byName['ce-dogfood'].invocation.modelInvocable, false, 'ce-dogfood should stay manual-only')
  const polish = byName['ce-polish']
  assert.equal(polish.invocation.userInvocable, true)
  const adapter = byName['ce-dsh-host']
  assert.equal(adapter.invocation.modelInvocable, true)
})

test('loads a body from the package', { skip }, async () => {
  const plugin = await import(pathToFileURL(join(root, 'lib', 'index.js')).href)
  const { app } = await boot(plugin)
  const def = await app.skills.get('ce-plan')
  assert.match(def.content, /plan/i)
})
