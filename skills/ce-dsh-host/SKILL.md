---
name: ce-dsh-host
description: "Binds Compound Engineering's host-neutral dispatch language to DeepSeek Harness subagents and optional Agent Teams task tools. Use when a CE skill dispatches reviewers, panel peers, media analyzers, or implementation units; when a CE step must collect child results before its final answer; or when a CE workflow coordinates work through the shared task board."
---

# CE on DeepSeek Harness

**Outcome.** A CE subagent runs through DeepSeek Harness's ordinary subagent runtime: the orchestrator starts it by name, keeps useful work moving while it runs, collects its result from a completion notice or the artifact on disk, and reads the artifact rather than the launch acknowledgement when merging.

**Done.** Every required launch has a collected result or is recorded as failed or incomplete. When a bound expires, stop requests go to every remaining local child you started and to any descendants still running beneath it; acceptance is not proof that work stopped. The final answer does not claim coverage whose result never arrived.

## Pick the primitive

The tools below come from the current DSH subagent runtime. This integration does not mount a separate teammate-spawning API or an alternate batch-agent runner.

| The work is | Use | What to expect |
|---|---|---|
| A fresh independent child — a reviewer, researcher, peer, or implementation unit | `subagent({ description, prompt, name?, provider?, model?, reasoning_effort? })` | A new child that does not see the conversation. This is the default for CE reviewers and panel peers. `description` is a short display label; `prompt` is the complete brief. |
| A child that deliberately needs the caller's conversation context | `subagent_fork(...)` | A forked child that sees prior context but not the current in-flight turn. This preset does not enable model overrides on the fork tool. Do not use a fork merely to avoid writing a brief. |
| A review that explicitly wants the named reviewer tool | `ce_reviewer({ description, prompt, name?, provider?, model?, reasoning_effort? })` | A second named instance of the same spawn provider, reserved for review. It is not required by upstream CE skills, and is not a second independent model by itself. Do not launch the same review through both `subagent` and `ce_reviewer`. |
| Discover an allowed child route | `list_subagent_models(...)` | Returns routes allowed by the host's model-selection policy. The generic `subagent` tool owns discovery in this preset. |
| Steer or resume a child | `send_message({ agent, message })` | The child's name comes from the launch result or `list_agents`. Success is inbox acceptance, never the child's reply. A working child is steered at its next step; an inactive local child starts or resumes a turn. A non-continuable external backend rejects follow-ups. |
| Inspect who is running | `list_agents({})` | A snapshot of the caller's subagent tree with full names, normal `running` or `inactive` status, descriptions, and shared concurrency slots. Diagnostic statuses `corrupt`, `unsupported`, or `unavailable` mean that row's own descendants could not be read; the row is still a member you can message. Status is turn activity, not task success. |
| Stop a descendant at the deadline | `interrupt_agent({ agent })` | Requests a stop of that local descendant's current turn; queued messages stay parked. Subagents it started keep running, so request stops for them too. It returns acceptance without waiting for the target to stop. A local child remains continuable with `send_message`; external executions stop permanently and reject follow-ups. It cannot stop the caller itself, a sibling, or a non-descendant. |
| Await next-step input inside a bounded wait | `wait_agent({ timeout_ms })` | Waits for the exact caller's next-step inbox—messages, completion notices, and user steering. It does not watch an agent's status or the task board. |
| Coordinate durable work items when Team mode is on | `team_task_*` | Shared task-board operations, offered only while the root Session enables Team mode. See below. |
| Run a background shell process, such as the PR detector | `bash` with `run_in_background`, then `job_output({ wait: true, ... })` | This is a process wait, not a subagent dispatch. See `references/background-watch.md`. |

A child starts in the caller's workspace directory; `subagent` takes no directory argument. Give absolute paths in the brief for the persona or prompt asset, scope rules, criteria, diff, and artifact path. Children inherit the caller's preset revision by default.

## Launch and collect

1. Resolve the brief and write the complete initial prompt to disk or into the launch call. Pass paths rather than inlining a persona unless the calling skill's template requires inlining it.
2. Start independent children together in one assistant message. A batch is N launches, each with a distinct `name` such as `<skill>-<persona>-<run4>` (lowercase and hyphenated). A duplicate name is a startup error; choose another suffix and relaunch. An omitted name gets a generated name such as `agent-1`, which is fine for a single child but harder to address in a batch.
3. Treat every `started subagent <name>` result as a **launch acknowledgement only**. The tool does not return the child's answer.
4. Continue useful work while children run. The runtime automatically sends a completion notice to the caller; its text includes the child's final answer unless the child sent the caller a message immediately before finishing. A notice that reaches an idle parent starts a new turn, so when only required results remain, **yield the turn instead of busy-polling or sleeping**, and resume on the notice. Do not present a final answer while required child results are still outstanding.
5. Collect each child from its completion notice or its message, or from the artifact it was told to write. Whichever arrives first is the fact the merge reads, consumed once. An acknowledgement is not collected evidence. If a child reports success but its promised artifact is missing, note that in the merge.
6. When only waiting is left inside a tool call that can issue programmatic tool calls, `wait_agent({ timeout_ms })` may be used as a bounded inbox wait. `timeout_ms` is an integer from 10000 to 3600000 and defaults to 30000. `timedOut: false` means input is pending, not that a reviewer succeeded; `timedOut: true` is only a timeout, not failure or success. It does not wake on agent-status or task changes. Do not replace native completion notices with a polling loop in the conversation.
7. When the calling skill's bound expires, inspect what is still active with `list_agents`, request `interrupt_agent` for the remaining local descendants you started, and check their still-running descendants too: interrupting a child does not stop the subagents it started. Acceptance does not prove anything is quiet. Record anything uncollected as failed or incomplete under the skill's degraded-coverage rules. A runtime concurrency rejection is backpressure: keep the roster and retry according to the calling skill's capacity rules rather than silently shrinking the review set. `list_agents` reports the actual `running` and `limit` for this host.

`wait_agent` observes messages only; it does not start an idle agent. Use `send_message` when a child must act on a new instruction. A delivered result has no separate retrieval call: completion notices are delivered automatically, artifacts stay on disk, and explicit replies arrive as messages.

## Models differ from the session model when the host allows it

The generic `subagent` tool in this preset has model selection enabled. Pass `provider` and `model` together, and add `reasoning_effort` only with both; an effort-only call is rejected. With no route fields, the child inherits the parent's model and effort, unless the host configures a `defaultModel` route for model-selectable tools: that default replaces parent inheritance and uses the selected model's default effort. Tool- or provider-configured route defaults take precedence over the host default. When you explicitly select `provider` and `model` but omit `reasoning_effort`, the runtime clears inherited or configured effort and uses the selected model's default effort, even if that route matches the parent's. Pass an explicit effort when the task requires one. `list_subagent_models` shows the routes the host currently authorizes; authorization is checked at launch, not by this adapter. `ce_reviewer` exposes the same optional route fields. `subagent_fork` does not.

Use the calling skill's requested model or tier when it is available and authorized. When the host offers only the session route, follow that skill's documented fallback and say which model ran; a fresh child on the same model is not an independent cross-provider peer. If the skill requires a genuinely different provider and none is available, record that blocker instead of disguising the same-model run as cross-model verification. External CLI routes, when configured, run inside a normal child and derive independence from the CLI, not from a subagent tool name.

## Agent Teams and the shared task board

The `ce-team-tools` row supplies **only** `team_task_create`, `team_task_get`, `team_task_list`, and `team_task_update`. It does not supply a spawner, messenger, or waiter. Creating, messaging, listing, interrupting, and waiting on children are the ordinary `subagent`, `subagent_fork`, and control tools above and work when Team mode is off.

Team tools are offered only while the root Session enables Team mode. New Sessions default to Team mode off, even though the tools are mounted by the preset. When they are absent, say the shared board is unavailable and use ordinary subagents and todo state; do not pretend a teammate was created or a task recorded.

When Team mode is on:

- Use `team_task_create` as the durable inventory of dispatched work. Put the deliverable and done condition in the description; `write_scopes` are advisory workspace-relative prefixes only, so an artifact outside the workspace cannot be declared and belongs in the description as the deliverable. Use `blocked_by` only for ordering the calling skill already requires.
- Use `team_task_list` / `team_task_get` to inspect, then claim with `team_task_update({ action: 'claim', ... })` and the current revision before working; complete it after the artifact exists. The root may assign work to `lead` or a continuable descendant named by launch or `list_agents`.
- A task is a coordination record, not a wake-up or a delivery mechanism. Task changes do not end `wait_agent`, add an inbox message, or start an idle child. Use `send_message` when a child needs to act. The runtime owns completion delivery.
- Keep the task board distinct from `todo_write`. `todo_write` is the user-visible pipeline or stage view; the shared board carries the work items of dispatched agents. Do not mirror a whole CE stage list onto the board or put child tasks in the todo list.

## Read the references when needed

- `references/dispatch-protocol.md` — the launch, collection, deadline, and fallback procedure for CE dispatches.
- `references/primitive-map.md` — tool names, results, model selection, and the distinction between session todos and the shared board.
- `references/background-watch.md` — bounded background-job waiting for `ce-babysit-pr`.

## Harness memory, worktrees, and state

- **Session memory.** When a CE skill asks for prior-session history—`ce-compound` step 2 and its `references/session-history.md`—use the harness's own `session_search` and `session_event_search`. Do **not** run the bundled `scripts/session-history/*` decoders or `discover-sessions.sh`: they target Claude Code, Codex, Cursor, Pi and oh-my-pi files and do not know DSH sessions. If the query tools are absent or return nothing, say so and continue from repo files under `docs/solutions/`.
- **Workspaces and PRs.** If the deployment exposes `create_worktree`, prefer it over shell `git worktree`. If the Forge bundle is present, read PR state through it instead of shelling out. These are conditional host capabilities, not reasons to claim a tool exists when it is absent.

## Say the degraded path out loud

When a primitive this skill names is unavailable—no subagent tool because of depth or scope, no authorized second model route, no Team mode, no session-query tools—state that in the report and name the fallback taken. Do not silently run a review inline and present it as an independent dispatch. The adapter's job is to make the real harness behavior legible, not to reproduce an older agent-team API that DSH no longer has.
