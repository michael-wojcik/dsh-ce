import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const yaml = await import('js-yaml')

test('bundle manifest declares the patch', () => {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml')
  assert.ok(pkg.dsh.engines.dsh)
})

test('package metadata declares one current DSH engine baseline', () => {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'))
  assert.equal(pkg.engines.dsh, '>=0.4.0-alpha.1')
  assert.equal(pkg.dsh.engines.dsh, '>=0.4.0-alpha.1')
  assert.equal(lock.packages[''].engines.dsh, pkg.dsh.engines.dsh,
    'the lockfile root must declare the same DSH range as the package manifest')
})

function loadPreset() {
  const source = readFileSync(join(root, 'cordis.patch.yml'), 'utf8')
  const patch = yaml.load(source.replace(/!!js /g, ''))
  return { source, preset: patch[0].insert[0] }
}

test('preset composes the standard tool set plus the CE rows', () => {
  const { preset } = loadPreset()
  assert.equal(preset.name, '@deepseek-ai/dsh-agent-preset')
  assert.equal(preset.config.id, 'compound')
  assert.equal(preset.config.order, 9)
  assert.equal(preset.config.name, 'Compound Engineering')
  const rows = preset.config.plugins
  const byId = Object.fromEntries(rows.map((row) => [row.id, row]))
  const names = preset.config.plugins.map((p) => p.name)
  for (const needed of [
    '@deepseek-ai/dsh-tool-bash',
    '@deepseek-ai/dsh-tool-fs',
    '@deepseek-ai/dsh-tool-skill',
    'dsh-ce',
    '@deepseek-ai/dsh-tool-agent-team',
    '@deepseek-ai/dsh-tool-subagent',
  ]) {
    assert.ok(names.includes(needed), 'missing ' + needed)
  }
  const fsSearch = byId['tool-fs-search']
  assert.equal(fsSearch.config.sampleOverCapGlobResults, false)
  const todo = byId['tool-todo']
  assert.equal(todo.config.allowParallelInProgress, true)
})

// A preset is a complete per-Agent plugin list, not an overlay on Standard.
// Keep this inventory in step with the host's presets/standard.patch.yml when
// updating the supported DSH version.
test('preset restores the complete Standard capability surface', () => {
  const { preset } = loadPreset()
  const rows = preset.config.plugins
  assert.deepEqual(rows.map((row) => row.id), [
    'persona',
    'progress-updates',
    'agent-instructions',
    'time-context',
    'tool-bash',
    'tool-pwsh',
    'tool-fs',
    'tool-fs-search',
    'tool-jobs',
    'tool-schedule',
    'skill-filesystem',
    'tool-skill',
    'command-goal',
    'tool-goal',
    'planning',
    'compaction',
    'tool-subagent-control',
    'tool-subagent',
    'tool-subagent-fork',
    'tool-ask-user',
    'tool-todo',
    'tool-web',
    'tool-cordis',
    'present',
    'tool-document',
    'tool-plugin-manager',
    'tool-plugin-market',
    'ce-skills',
    'ce-reviewer',
    'ce-team-tools',
  ])
  const byId = Object.fromEntries(rows.map((row) => [row.id, row]))
  assert.equal(byId['progress-updates'].name, '@deepseek-ai/dsh-progress-updates')
  assert.equal(byId['tool-pwsh'].name, '@deepseek-ai/dsh-tool-pwsh')
  assert.equal(byId['command-goal'].name, '@deepseek-ai/dsh-command-goal')
  assert.equal(byId['tool-goal'].name, '@deepseek-ai/dsh-tool-goal')
  assert.equal(byId['tool-web'].config.fetch, true)
  assert.equal(byId['tool-cordis'].name, '@deepseek-ai/dsh-tool-cordis')
  assert.equal(byId['present'].name, '@deepseek-ai/dsh-tool-present')
  assert.equal(byId['tool-document'].name, '@deepseek-ai/dsh-tool-document')
  assert.equal(byId['tool-plugin-manager'].name, '@deepseek-ai/dsh-plugin-manager/tools')
  assert.equal(byId['tool-plugin-market'].name, '@deepseek-ai/dsh-plugin-market/tools')
  assert.equal(byId['tool-plugin-market'].disabled, true)

  const planning = byId.planning
  assert.equal(planning.name, 'cordis:group')
  assert.equal(planning.group, true)
  assert.equal(planning.isolate?.planMode, true)
  assert.deepEqual(planning.config.map((row) => row.name), ['@deepseek-ai/dsh-plan-mode'])
  assert.match(planning.config[0].config.section, /exit_plan_mode/)

  const skillFs = byId['skill-filesystem']
  assert.match(skillFs.config.customSkillDirs[0], /dsh-agent-preset\/package\.json/)
  assert.match(skillFs.config.customSkillDirs[0], /'skills'/)
})

test('preset uses platform conditions and host-context enablement from Standard', () => {
  const { source } = loadPreset()
  assert.match(source, /id: tool-bash[\s\S]*?disabled: !!js process\.platform === 'win32'/)
  assert.match(source, /id: tool-pwsh[\s\S]*?disabled: !!js process\.platform !== 'win32'/)
  assert.match(source, /id: tool-plugin-manager[\s\S]*?disabled: !!js "!ctx\.get\('profileContext'\)"/)
})

test('delegation rows match the current subagent contract and one discovery owner', () => {
  const { source, preset } = loadPreset()
  const rows = preset.config.plugins
  const byId = Object.fromEntries(rows.map((row) => [row.id, row]))
  const controls = byId['tool-subagent-control']
  assert.equal(controls.name, '@deepseek-ai/dsh-tool-subagent-control')
  assert.equal(controls.config.interrupt, true, 'interrupt_agent must be mounted for CE deadlines')
  const readme = readFileSync(join(root, 'README.md'), 'utf8')
  assert.match(readme, /one intentional CE-specific override is `tool-subagent-control\.config\.interrupt: true` \(Standard uses `false`\)/)
  assert.match(source, /Standard sets this false; CE enables it for deadline cleanup/)

  const spawn = byId['tool-subagent']
  assert.equal(spawn.name, '@deepseek-ai/dsh-tool-subagent')
  assert.deepEqual(spawn.config, {
    provider: 'spawn',
    toolName: 'subagent',
    modelSelection: true,
    modelDiscovery: true,
  })
  const fork = byId['tool-subagent-fork']
  assert.equal(fork.name, '@deepseek-ai/dsh-tool-subagent')
  assert.deepEqual(fork.config, { provider: 'fork', toolName: 'subagent_fork' })
  assert.equal(fork.config.modelSelection, undefined)
  assert.equal(fork.config.modelDiscovery, undefined)

  const reviewer = byId['ce-reviewer']
  assert.equal(reviewer.name, '@deepseek-ai/dsh-tool-subagent')
  assert.deepEqual(reviewer.config, {
    provider: 'spawn',
    toolName: 'ce_reviewer',
    modelSelection: true,
    modelDiscovery: false,
  })
  const discoveryOwners = rows.filter((row) => row.config?.modelDiscovery === true)
  assert.deepEqual(discoveryOwners.map((row) => row.id), ['tool-subagent'],
    'the host allows only one list_subagent_models discovery owner per tool scope')
})

test('CE rows stay scoped to the preset and the team package supplies only the board', () => {
  const { preset } = loadPreset()
  const rows = preset.config.plugins
  assert.deepEqual(rows.slice(-3), [
    { id: 'ce-skills', name: 'dsh-ce' },
    {
      id: 'ce-reviewer',
      name: '@deepseek-ai/dsh-tool-subagent',
      config: {
        provider: 'spawn',
        toolName: 'ce_reviewer',
        modelSelection: true,
        modelDiscovery: false,
      },
    },
    { id: 'ce-team-tools', name: '@deepseek-ai/dsh-tool-agent-team' },
  ])
})

// The web bundle disables the host-plane compaction rows, so each preset owns a
// per-Agent compaction group. A preset that omits it silently loses automatic
// compaction, context-overflow recovery, and `/compact`.
test('preset mounts a per-Agent compaction group', () => {
  const { preset } = loadPreset()
  const group = preset.config.plugins.find((row) => row.id === 'compaction')
  assert.ok(group, 'missing compaction group')
  assert.equal(group.name, 'cordis:group')
  assert.equal(group.group, true)
  assert.equal(group.isolate?.compaction, true)
  assert.equal(group.isolate?.toolResultPruner, true)
  const names = group.config.map((row) => row.name)
  for (const needed of [
    '@deepseek-ai/dsh-compaction-basic',
    '@deepseek-ai/dsh-command-compact',
    '@deepseek-ai/dsh-compaction-tool-result-pruner',
  ]) {
    assert.ok(names.includes(needed), 'missing ' + needed)
  }
  const pruner = group.config.find((row) => row.id === 'tool-result-pruner')
  assert.deepEqual(pruner.config, { thresholdChars: 8192, headChars: 4096, tailChars: 1024 })
})
