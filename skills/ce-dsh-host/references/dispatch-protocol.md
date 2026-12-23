# Dispatch protocol on DeepSeek Harness

This file binds the dispatch steps in CE skills to the current DSH subagent runtime. The governing idea is simple: a launch is not a result. Start real independent children, keep working while they run, collect each required result before the final answer, and disclose any dispatch that did not complete.

## What counts as collected

A dispatch is collected when one of these arrives:

- the child's **completion notice**, delivered automatically by the runtime to the caller, carrying its final answer unless the child sent a message just before finishing;
- a **message** from the child containing its report; or
- the **artifact** it was instructed to write on disk.

Whichever factual result arrives first is consumed once. A `started subagent <name>` acknowledgement, a task-board update, a status line from `list_agents`, or a statement that a child is still running is not a collected result.

## 1. Resolve the brief

Resolve absolute paths before launching: the run directory, each selected persona or prompt asset, the scope-rules file, criteria files named by a persona, and the diff (a path for a staged review, never pasted diff text). Take the run directory from the calling skill's artifact-root rules so a relocated artifact root moves with it.

Carry the calling skill's review context, not just the diff: scope mode, the head ref for a remote scope, PR metadata when there is a PR, the changed-file list, intent summary, and run ID.

The generic `subagent` starts a fresh child that does not see the conversation. Use `subagent_fork` only when inherited conversation context is genuinely needed; it is a different primitive, not a speed-up for a review. `ce_reviewer` is an optional named spawn tool for review work; if it is visible, it is equivalent to choosing one fresh child, not proof that a different provider exists.

## 2. Record the launch when the board is available

Run `team_task_list({})` or check for `team_task_create` before claiming the shared board exists. `team_task_*` is offered only while the root Session has Team mode on; new Sessions default to off. With Team mode off, skip this step and say the board is unavailable; ordinary subagent dispatch still works.

When available, create one task per dispatch:

- Subject names the work and persona so later readers can distinguish runs.
- Description carries the deliverable, the done condition, and the artifact path; the artifact is the fact.
- `write_scopes` are advisory workspace-relative prefixes. An artifact under the OS temp root cannot be expressed as a scope; put it in the description as the deliverable and declare only workspace writes the dispatch may make.
- `blocked_by` only expresses ordering the calling skill already defines.

The board is durable coordination, not a waiter. Task creation, claims, and completion do not wake `wait_agent`, send an inbox message, or start an idle child. If a child must act on a task instruction, `send_message` it.

## 3. Launch the child

Call the appropriate tool with a short display `description`, the complete `prompt`, and an optional unique `name`:

```
subagent({ name: 'ce-review-logic-7f3a', description: 'Review correctness', prompt: <complete brief> })
```

Name each child in a batch with a unique, lowercase, hyphenated suffix such as the last four characters of the run ID. Names are unique among the caller's children; a duplicate is a startup error, so choose another suffix and retry. Omitted names are generated (`agent-1`, etc.) and acceptable for a single child.

The prompt carries, in order: the persona or prompt-asset path with the instruction to follow it; the scope-rules and criteria paths; the diff path; review context; the artifact path and that it is the only permitted write; the shared task id and instruction to claim before working and complete after writing (only when Team mode supplied a task); the compact-return shape; and the instruction to send the lead one compact JSON message if the skill expects a message. A child has full tool access and reads its own files from disk; do not paste an entire persona unless the calling skill's template requires it.

A batch is N launches and N distinct children. Start independent launches together in one assistant message. `subagent` takes no directory argument—the child starts in the caller's workspace directory, so paths in the brief must be explicit.

For a dispatch that must run on an authorized different route, pass `provider` and `model` together to `subagent` (or to `ce_reviewer` when that named tool is the chosen one), optionally with `reasoning_effort`. Omitting all route fields inherits the parent's model and effort unless a host `defaultModel` or tool/provider route default replaces that inheritance; a host default uses the selected model's default effort. Once `provider` and `model` are explicitly selected, omitted `reasoning_effort` uses that model's default rather than inheriting the parent's effort, even on the parent's route. Query `list_subagent_models` when route availability is unknown. `subagent_fork` takes no model-selection fields. A fresh same-model child is still useful independent context, but it is not a cross-provider peer.

## 4. Continue, then collect

The launch call returns `started subagent <name>` immediately; it does not return the child's result. While children run, do useful independent work on the calling skill's critical path. When nothing useful remains except their results, yield the turn rather than polling, sleeping, or inventing a result. The runtime's completion notice wakes an idle parent with a new turn. This is how a native CE orchestration remains active without a detached background poll loop.

When a tool call can issue programmatic tool calls and a bounded wait is required, `wait_agent({ timeout_ms })` waits for the exact caller's next-step inbox. `timeout_ms` is an integer between 10000 and 3600000, defaulting to 30000. Results are only `{ timedOut }`: `false` means input is pending, `true` means the wait expired. It does not report agent status, task changes, or success. Pending input is delivered after code execution, so do not use it as a substitute for checking the actual report or artifact.

As notices or reports arrive, check them against the promised artifact on disk. Stop when every required dispatch has a report or artifact. A timeout is not failure by itself and a launch acknowledgement is not collection. If a call can no longer make progress, take the failure direction below.

## 5. Deadline, release, and record

- The bound is the aggregate wall-clock limit the calling skill states for its stage. When it expires, use `list_agents({})` to see what is still active in the caller's tree.
- Call `interrupt_agent({ agent })` for descendants the caller started that must stop. It only requests that the target stop its current turn, returns acceptance without waiting, and does not erase history. Local queued messages remain parked; a local child stays continuable. External executions stop permanently and cannot receive follow-ups. **Subagents the interrupted target started keep running**, so walk the active tree and request stops for those descendants too. Acceptance is not proof that any of them is quiet.
- Record anything uncollected when the deadline expires as failed or incomplete coverage under the calling skill's degraded-coverage rules, whether or not a stop request was accepted. Do not silently count it as having reviewed.
- A child that reports but whose artifact is missing is collected with that defect noted; the merge reads artifacts and may degrade to the compact return if the calling skill allows it.
- A working child can be steered with `send_message({ agent, message })`. Acceptance returns a message id, never a reply. An inactive local child resumes when messaged. Do not wait for a task-board change to resume it.
- The final answer must not claim required coverage that was never collected. If the user asks for only a launch and moves on, report the launch honestly as running; do not present it as a finished review.

## Backpressure and the fallback ladder

The runtime reports capacity through launch errors and `list_agents` (`running` and `limit`). A concurrency rejection is backpressure when launches are temporarily above the host's current limit: keep the roster and retry according to the calling skill's capacity rules rather than silently reducing the requested review set. Slots are the shared subagent pool, not a cumulative teammate count. If a required dispatch still cannot be admitted within the calling skill's tolerance, record it as incomplete and follow that skill's fallback rather than claiming full coverage.

Use the first rung that is actually available in the current agent:

1. **Ordinary subagent tools** — `subagent` for fresh independent work; `subagent_fork` only when inherited conversation is needed. Model fields are usable only when the tool exposes them and the host authorizes the route. This is the normal CE preset path and does not depend on Team mode.
2. **Named review delegation** — if `subagent` is unavailable but `ce_reviewer` is visible, it can launch a review child through the same runtime. Do not treat it as a second provider or launch duplicate reviews through both names.
3. **Inline attributed work** — if no delegation tool is visible to the current agent (for example, a leaf child at its depth cap), perform the work inline only where the calling skill permits it, label it as non-independent attributed analysis, and state the lost coverage in the result.

This preset does not mount a generic batch-agent script runner, so do not write a CE brief around one. If some other deployment offers an additional tested delegation primitive, use it only when its own contract supplies real results; never mistake a tool name inherited from an older DSH release for an available capability. The adapter names current tools because the runtime, not the skill prose, decides what exists.
