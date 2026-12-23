# DeepSeek Harness primitive map

Read this when a dispatch needs a primitive you have not used yet in this session, or when a launch fails. The procedure itself is in `references/dispatch-protocol.md`.

## Tool names

CE prose names capabilities, not tools. In this harness they are:

| CE says | DeepSeek Harness tool |
|---|---|
| the platform's file-read / write / edit tool | `read`, `write`, `edit` |
| run a command | `bash` (and `pwsh` on Windows hosts) |
| search file contents / find files | `grep`, `glob` |
| the host's subagent primitive | `subagent` for a fresh child; `subagent_fork` only for deliberate conversation inheritance |
| a named native reviewer | `ce_reviewer` when present; optional, not required by upstream CE |
| discover allowed child models | `list_subagent_models`, registered by the `subagent` instance |
| send a follow-up or steer a child | `send_message({ agent, message })` |
| inspect the subagent tree | `list_agents({})` |
| stop a descendant at a deadline | `interrupt_agent({ agent })` |
| wait for the caller's next-step inbox | `wait_agent({ timeout_ms })` |
| session-visible task list | `todo_write` |
| shared coordination board, only in Team mode | `team_task_create`, `team_task_get`, `team_task_list`, `team_task_update` |
| a durable scheduler | `schedule_create` |
| ask the user | `ask_user_question` |
| web search / fetch | `web_search`, `web_fetch` when the mounted web tool is ready for the session's route |

The previous teammate-spawning API and generic batch-script runner are not current DSH primitives and this preset does not mount them. Do not infer one from an old adapter document.

## Delegation tools and what they take

- **`subagent`** — fresh child, does not see the conversation. Required `description` and `prompt`; optional unique `name`; optional `provider`, `model`, and `reasoning_effort` because this preset enables model selection. The child starts in the caller's workspace and inherits the current preset revision by default. Every call is asynchronous: success is `started subagent <name>`, not the child's answer.
- **`subagent_fork`** — forked child with prior conversation context but not the caller's in-flight turn. Use it only when that inheritance is wanted. This preset does not enable route fields on it.
- **`ce_reviewer`** — another named instance of the same spawn provider, reserved for review by this adapter; its schema is not technically narrower. It accepts the same fresh-child brief and optional route fields. With `subagent` present, use the generic tool for CE dispatches; do not duplicate one review across both tools.

A child has full tool access and reads its own persona and diff files from disk. Pass absolute paths in the prompt rather than inlining a persona unless the calling skill's contract says to inline it.

## Collection and control semantics

| Primitive | What a useful result is |
|---|---|
| `subagent`, `subagent_fork`, `ce_reviewer` | Runtime-delivered completion notice (its final answer), a message from the child, or the promised artifact on disk. A `started subagent …` receipt proves only that the launch was accepted. |
| `send_message` | Inbox acceptance (`messageId`) at most. It is not a reply and does not prove work finished. A working target is steered at its next step; an inactive local target resumes. The caller must be the live root or a resident continuable descendant, and target must be in the same tree. |
| `list_agents` | A snapshot: `{ running, limit, agents }`. Rows carry a full name such as `lead`, `reviewer`, or `reviewer/checker`, a description when available, and normally `running` or `inactive`. Diagnostic statuses `corrupt`, `unsupported`, or `unavailable` mean that row's own descendants could not be read; the row itself is still a member you can message. Status is turn activity, not task success or completion. It reserves no slot and can become stale. |
| `interrupt_agent` | Acceptance of a stop request for a descendant, not proof the child is quiet. It asks the target to stop its current turn; local queued messages stay parked and the local child remains continuable. Subagents the target started keep running, so the caller must also request stops for those descendants. External executions stop permanently and reject follow-ups. The caller cannot interrupt itself, a sibling, or a non-descendant. |
| `wait_agent` | `{ timedOut: false }` when input is pending for this caller's next-step inbox, or `{ timedOut: true }` at expiry. `timeout_ms` is an integer from 10000 to 3600000, default 30000. It observes messages, completion notices, and user steering—not task changes or agent-status changes. It neither consumes the input nor starts an agent. Pending input is delivered after code execution completes. |
| `bash` with `run_in_background` | `job_output({ wait: true, ... })` blocks for that background process until output or timeout. It is not a subagent tool and is covered in `references/background-watch.md`. |

The subagent runtime sends completion notices automatically while the caller is online. An idle parent receiving one starts a new turn. That is why the native loop yields instead of polling; the result is still required before a final answer. Batch-script arrays or `null` results from older harnesses do not apply here.

## The task surface is two things, not one

CE skills say "use the platform's task-tracking capability when available" and, on Claude Code, name `TaskCreate` / `TaskUpdate` / `TaskList`. Those tools do not exist here. This harness has two distinct task mechanisms:

- **`todo_write`** is the session task list visible to the user. It is where a pipeline or stage-level view belongs—`lfg`'s stage view, `ce-plan`'s route-level outcomes, `ce-work`'s unit list, and progress display.
- **`team_task_create` / `team_task_get` / `team_task_list` / `team_task_update`** are the shared board, mounted by this preset but offered only while the root Session enables Team mode. They add, read, claim, assign, and complete dispatched work items. Board rules: list/get, claim with the current revision, do the work, then complete. The root may assign to `lead` or a reachable continuable descendant named by launch or `list_agents`; other agents claim for themselves. Updates enforce ownership and revision checks. `team_task_list` pages at most 100 tasks.

Putting a stage view on the shared board mixes planning with teammate work items. Putting child tasks on `todo_write` loses ownership and dependency records. Keep them apart.

The board is not a messaging or wake mechanism: task changes do not end `wait_agent`, add inbox messages, or start idle children. Use `send_message` when somebody must act. The runtime owns completion notifications. Team mode is a Session setting, not enabled by mounting this plugin; when the four tools are absent, say the board is unavailable.

## `write_scopes` are workspace-relative

`write_scopes` are advisory file or directory prefixes relative to the workspace root. Absolute paths and `..` segments are rejected. An artifact under the OS temp root therefore cannot be a scope; name it in the task description as the deliverable and list only workspace paths the unit may modify. Overlap is advisory, not a lock; split parallel writes into disjoint scopes.

## Models, independence, and fallbacks

- **Fresh child, same provider/model:** useful independent context because it does not inherit the caller's conversation or conclusions, but not an independent cross-provider peer. Disclose the model used when a skill cares about diversity.
- **Authorized different in-harness route:** pass `provider` and `model` together to `subagent` or `ce_reviewer`, optionally `reasoning_effort`. An effort-only call is rejected. With no route fields the child inherits the parent's model and effort unless the host's `defaultModel` for model-selectable tools or a tool/provider route default replaces that inheritance; a host default uses the selected model's default effort. An explicit `provider`/`model` selection with omitted effort uses that model's default effort instead, even on the parent's existing route. `list_subagent_models` reports allowed routes; an explicit choice is preflighted against the host policy. `subagent_fork` does not expose these fields.
- **Host exposes only the session route:** use the calling skill's documented same-model fallback or report the missing second route. Never present the session model rerun as independent cross-model verification.
- **External CLI route:** a normal subagent hosts the CLI and reports its output; independence comes from the CLI. This does not require a subagent model override.
- **No delegation tool visible to this agent:** if a child is at its depth cap or a tool is out of scope, do the work inline only where the calling skill permits, mark it non-independent attributed analysis, and state the lost coverage.

The runtime's shared concurrency limit is observed through `list_agents` (`running` and `limit`). A launch rejection from temporary pressure is backpressure: follow the calling skill's capacity rules and retry without silently shrinking the batch. No cumulative team-member budget from the older teammate API applies here. When a required dispatch cannot complete within the bound, record it as incomplete and take the calling skill's fallback.

## Durable ownership

Ordinary subagent tools support durable work across turns: launch named children, record their work on the shared board only in Team mode, use `send_message` to steer or resume a local child, and collect its completion notice or artifact. `wait_agent` observes inbox input; it never starts an idle member. Message one with `send_message`, then collect its result. Do not claim a child was created, steered, or completed unless the corresponding result or artifact is in hand.
