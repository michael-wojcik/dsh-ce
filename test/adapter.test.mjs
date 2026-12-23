import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const docs = join(root, 'skills/ce-dsh-host')
const skill = readFileSync(join(docs, 'SKILL.md'), 'utf8')
const protocol = readFileSync(join(docs, 'references/dispatch-protocol.md'), 'utf8')
const primitives = readFileSync(join(docs, 'references/primitive-map.md'), 'utf8')
const watch = readFileSync(join(docs, 'references/background-watch.md'), 'utf8')
const adapter = [skill, protocol, primitives].join('\n')

test('adapter binds memory to session-query tools, not bundled decoders', () => {
  assert.match(skill, /session_search/)
  assert.match(skill, /session_event_search/)
  assert.match(skill, /Do \*\*not\*\* run the bundled/)
  assert.match(skill, /`discover-sessions\.sh`/)
  assert.match(skill, /do not know DSH sessions/)
})

test('adapter binds team state, worktrees, and the honesty rule', () => {
  assert.match(skill, /team_task_create/)
  assert.match(skill, /create_worktree/)
  assert.match(skill, /Say the degraded path out loud/)
})

test('adapter uses current DSH subagent tools and not the retired teammate API', () => {
  for (const name of [
    'subagent',
    'subagent_fork',
    'ce_reviewer',
    'list_subagent_models',
    'send_message',
    'list_agents',
    'interrupt_agent',
    'wait_agent',
    'team_task_create',
    'team_task_get',
    'team_task_list',
    'team_task_update',
  ]) {
    assert.match(skill, new RegExp('`' + name + '[`({]'), 'SKILL.md should name ' + name)
  }
  assert.doesNotMatch(adapter, /spawn_teammate/)
  assert.doesNotMatch(adapter, /run_in_background:\s*false/)
  assert.doesNotMatch(adapter, /Only the Lead|Lead-only|cumulative count of teammates/)
  assert.doesNotMatch(adapter, /`workflow`\s+(?:batch|script|tool|with)/)
})

test('adapter treats launch as asynchronous and collection as result or artifact', () => {
  assert.match(skill, /started subagent <name>.*launch acknowledgement only/s)
  assert.match(skill, /completion notice/i)
  assert.match(skill, /yield the turn/i)
  assert.match(skill, /Do not present a final answer while required child results are still outstanding/)
  assert.match(protocol, /a launch is not a result/i)
  assert.match(protocol, /An? .*acknowledgement.*not a collected result/s)
  assert.match(protocol, /final answer must not claim required coverage/)
})

test('adapter describes wait_agent inbox semantics, not status or task wakeups', () => {
  assert.match(skill, /next-step inbox/)
  assert.match(skill, /integer from 10000 to 3600000/)
  assert.match(skill, /Task changes do not end `wait_agent`/)
  assert.match(skill, /does not watch an agent's status or the task board/i)
  assert.match(skill, /`timedOut: true` is only a timeout/)
  assert.match(skill, /does not start an idle agent|never starts an idle member/i)
})

test('adapter describes controls and deadlines as current runtime operations', () => {
  assert.match(skill, /Success is inbox acceptance, never the child's reply/)
  assert.match(skill, /`running` or `inactive`/)
  assert.match(skill, /Diagnostic statuses `corrupt`, `unsupported`, or `unavailable`/)
  assert.match(skill, /row is still a member you can message/)
  assert.match(skill, /Subagents it started keep running, so request stops for them too/)
  assert.match(skill, /returns acceptance without waiting for the target to stop/)
  assert.match(skill, /local child remains continuable with `send_message`; external executions stop permanently and reject follow-ups/)
  assert.match(skill, /cannot stop the caller itself, a sibling, or a non-descendant/)
  assert.match(protocol, /`interrupt_agent\(\{ agent \}\)`.{0,120}descendants the caller started/s)
  assert.match(protocol, /\*\*Subagents the interrupted target started keep running\*\*/)
  assert.match(protocol, /Acceptance is not proof that any of them is quiet/)
  assert.match(protocol, /Record anything uncollected\b.{0,120}as failed or incomplete/i)
  assert.match(primitives, /also request stops for those descendants/)
  assert.match(primitives, /External executions stop permanently and reject follow-ups/)
})

test('adapter narrows Agent Teams to the opt-in shared board and keeps ordinary subagents', () => {
  assert.match(skill, /supplies \*\*only\*\* `team_task_create`/)
  assert.match(skill, /Team tools are offered only while the root Session enables Team mode/)
  assert.match(skill, /New Sessions default to Team mode off/)
  assert.match(skill, /work when Team mode is off/)
  assert.match(skill, /does not supply a spawner, messenger, or waiter/)
  assert.match(skill, /`todo_write`.{0,220}shared board carries/s)
  assert.match(skill, /Task changes do not end `wait_agent`/)
})

test('adapter exposes authorized child routes without promising a second provider', () => {
  assert.match(skill, /`provider` and `model` together/)
  assert.match(skill, /`reasoning_effort` only with both/)
  assert.match(skill, /explicitly select `provider` and `model` but omit `reasoning_effort`.*uses the selected model's default effort.*even if that route matches the parent's/s)
  assert.match(skill, /With no route fields.*inherits the parent's model and effort.*unless the host configures a `defaultModel` route for model-selectable tools.*replaces parent inheritance and uses the selected model's default effort/s)
  assert.match(primitives, /With no route fields.*inherits the parent's model and effort unless the host's `defaultModel` for model-selectable tools or a tool\/provider route default replaces that inheritance/s)
  assert.match(protocol, /Omitting all route fields inherits the parent's model and effort unless a host `defaultModel` or tool\/provider route default replaces that inheritance/)
  assert.match(protocol, /Once `provider` and `model` are explicitly selected, omitted `reasoning_effort` uses that model's default rather than inheriting the parent's effort/)
  assert.match(skill, /`subagent_fork` does not|does not enable model overrides on the fork tool/)
  assert.match(skill, /list_subagent_models/)
  assert.match(skill, /not an independent cross-provider peer/i)
  assert.match(skill, /follow that skill's documented fallback/i)
})

test('background watcher keeps bounded job waits and never uses a foreground sleep', () => {
  assert.match(watch, /run_in_background: true/)
  assert.match(watch, /job_output.*wait: true/s)
  assert.match(watch, /foreground `sleep`/)
  assert.match(watch, /Timeout.*not a stop condition/i)
})
