# dsh-ce

[![Agents welcome](.github/agents-welcome.svg)](compound.yaml)

A DeepSeek Harness integration layer for [Compound Engineering](https://github.com/EveryInc/compound-engineering-plugin) (CE). CE's skills are vendored **unmodified** from upstream; everything DSH-specific lives in this package.

**Status:** verified live in the desktop app — preset-scoped catalog, a working `ce_reviewer` that spawns a child, the session-query memory binding, and `team_task_*` when teamwork is enabled. The repo is public at [michael-wojcik/dsh-ce](https://github.com/michael-wojcik/dsh-ce); published on npm as [`dsh-ce`](https://www.npmjs.com/package/dsh-ce). Reviewer independence needs a second configured provider.

## Verifying the composition without restarting the app

The app's own CLI and packages live in `app.asar`; extracting it gives a scratch runtime that can mount the bundle and report preset health:

```sh
npx @electron/asar extract /Applications/DeepSeek Harness.app/Contents/Resources/app.asar /tmp/dsh-asar/out
# scratch profile: bundles base + headless + dsh-ce, plus the preset registry row
DSH_HOME=/tmp/dsh-home node /tmp/dsh-asar/out/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js --profile verify "hello"
```

Without the registry row the preset reports `pending (waiting for service: agentPresets)`; with `@deepseek-ai/dsh-agent-preset-registry` mounted, `preset-compound` activates with no warning. That distinguishes "broken composition" from "the running Host has not reloaded".

## Preset maintenance

A preset's `config.plugins` list is a **full replacement** for the host plane, not an addition to it. DSH's web bundle disables host-plane rows for capabilities that must run per Agent — today that includes compaction, delegation, and tool-result pruning — and every preset must mount its own copy.

When DSH moves a host-plane capability into presets, mirror it here. Compaction is the cautionary case: `0.1.2` mounted no `compaction` group, so compound sessions silently had no automatic pressure condensation, no context-overflow recovery, and no `/compact`. The regression test in `test/manifest.test.mjs` asserts the group's shape; extend that pattern whenever a new per-Agent capability moves out of the host plane.

## Why this exists

CE is MIT, skills-only, and ships to fourteen hosts. Forking its prose is a maintenance tax paid per upstream release (the reference fork measured 11 conflicts, 2 new skills and 38 new dispatch sites after five weeks). This package keeps the content upstream and owns only the integration surface DSH provides:

| Pillar | Where it lives | Status |
| --- | --- | --- |
| **Preset-scoped skills** | bundle patch inserts preset `compound`; the provider and the skill tool mount inside it | **verified live**: CE session carried `ce-plan`/`ce-retro`/`ce-dsh-host`; a PTC session carried none |
| **Native cross-model reviewer** | preset child `ce_reviewer` (`@deepseek-ai/dsh-tool-subagent`, `modelSelection`, `modelDiscovery`) plus `list_subagent_models` | **works live**: spawned child `agent-1` and returned its `reviewer-ok`; an independent peer needs a second route |
| **Harness-native memory and state** | adapter overrides `ce-compound`'s session-history step with `session_search`/`session_event_search`, forbids the bundled decoders, maps phases to `team_task_*`, workspaces to `create_worktree`, PRs to Forge | **verified live**: memory answer matched the adapter; teamwork added `team_task_*` (40-tool schema); `create_worktree` present |
| **Everything else** | `skills/` is a byte-for-byte copy of upstream at `b36a974c` | verified by `diff -r` |

## Install

From GitHub today:

```sh
dsh plugin --profile web add git+https://github.com/michael-wojcik/dsh-ce.git
```

From npm once published:

```sh
dsh plugin --profile web add dsh-ce
```

Or in the app: **Plugins → Add plugin**, paste either spec (or an absolute checkout path), then Enable. The preset `compound` appears in the composer's mode menu as **Compound Engineering**. Sessions on other presets see none of these skills.

To install from Discover, enable the experimental **Custom plugin indexes** plugin, add `https://raw.githubusercontent.com/michael-wojcik/dsh-ce/main/index.json`, and install the listed version.

## The reviewer

The preset mounts a subagent tool named `ce_reviewer` and `list_subagent_models`. Model ids are returned only when a provider argument is supplied. With one configured provider an independent peer is impossible; the adapter requires the model to say so rather than substituting the session model.

## Provenance and sync

- Upstream: `EveryInc/compound-engineering-plugin` at `b36a974c` (upstream main, 10 commits after CE v3.41.0), 39 skills.
- `skills/` is unmodified; `skills/ce-dsh-host` is ours. `upstream.sha256` pins every vendored file, and a test fails when one byte drifts.
- Re-sync against a CE checkout at the target commit:

```sh
node scripts/sync-upstream.mjs --from /path/to/compound-engineering --commit <sha> --dry-run
node scripts/sync-upstream.mjs --from /path/to/compound-engineering --commit <sha>
node --test test/*.test.mjs
```

The script preserves `skills/ce-dsh-host`, removes skills upstream deleted, regenerates `upstream.sha256`, and updates `upstream.json`. The `sync-upstream` workflow runs every six hours against the latest CE release tag, validates, and updates one rolling PR. The pin may sit ahead of the latest release — it can track an upstream `main` commit newer than the newest release — so before syncing the workflow asks GitHub whether the release commit is a strict descendant of the pinned commit; if the pin is ahead it logs a notice and skips rather than downgrading, and sync resumes automatically with the first release that contains the pin.

## Automation

The pipeline is hands-off except for npm's 2FA approval:

1. **Sync** — every six hours (and on dispatch): read the latest CE release tag, confirm with the GitHub compare API that the release commit is ahead of the pinned commit (skip with a notice if the pin is ahead, fail without syncing if it has diverged or the API cannot answer), sync, run `npm test` + `npm pack --dry-run`, push `sync/ce-latest`, open or update one PR, wait for the PR's checks, then merge.
2. **Release on merge** — every push to `main` runs a read-only `detect` job that asks GitHub which pull requests are associated with the pushed head commit. Only a commit that belongs to a merged PR (regardless of which files it touched, and for merge, squash, and rebase merges alike) enters the serialized `release` job (job-level concurrency group `release-on-merge`, `cancel-in-progress: false`, `queue: max`, so pending releases queue in FIFO order instead of replacing one another). It bumps the patch version, commits `release: X.Y.Z` carrying a `Release-Source: <sha>` trailer, creates the annotated tag `vX.Y.Z` recording the same source, and pushes `main` and the tag atomically; the tag push starts `publish.yml`, which stages the npm publish with provenance. A rerun whose source merge commit already appears in a published release tag exits as already released without bumping again. Direct pushes, release commits, and bot commits such as Index latest are not associated with a merged PR, so they are skipped before entering the release queue.
3. **Index latest** — every 30 minutes: once npm's `latest` matches the package version, rebuild `index.json` and commit it.
4. **npm approval** — still manual: a maintainer approves the staged version with 2FA in **Settings → Staged Packages**.
5. **App update** — still manual: Plugins shows Update available.

Steps 1–3 need a fine-grained PAT stored as `SYNC_TOKEN` with Contents read/write, Pull requests read/write, and Checks read. Without it, read-only runs stay green but any run that must push, tag, or merge fails with a message naming the missing secret.

## Tests

```sh
node --test test/*.test.mjs
```

17 tests: 40 skills served (39 CE + adapter), 8 manual-only honoured, the sync gate's in-process decisions and CLI contract exercised (including side-effect-free import), the sync workflow's compare direction asserted, bodies load, preset wiring asserted, and every vendored CE file matches `upstream.sha256`.

## Contributing

Contributions from outside agents are welcome: install Compound Engineering and run `/afg` here, or point any agent at the `welcome:` block of `compound.yaml`.

<!-- Generated by skills/afg/scripts/contract.py table; do not edit by hand. -->

| We are looking for | Show us | Our promise |
|---|---|---|
| repair a failing check on the default branch | tests pass, proof the failing check is reproduced before the repair and passes after it | Anyone: a human looks, 7 days |
| fix wrong behavior | tests pass, proof a regression test that fails before the fix and passes after it | Anyone: a human looks, 7 days |
| add or correct behavior checks | tests pass, coverage the new tests exercise the stated behavior and fail when that behavior is removed | Anyone: a human looks, 7 days |
| correct or clarify documentation | tests pass, accuracy examples and commands were checked against the current behavior | Anyone: a human looks, 7 days |
| make code simpler without changing what it does | tests pass, behavior behavior and public names stay unchanged | Anyone: a human looks, 7 days |
| update a dependency | tests pass, compatibility the dependency changelog was reviewed and existing tests pass with the updated dependency | Anyone: a human looks, 7 days |

## Publishing

- Repository: [michael-wojcik/dsh-ce](https://github.com/michael-wojcik/dsh-ce)
- npm: [`dsh-ce`](https://www.npmjs.com/package/dsh-ce) is published. The tag workflow runs `npm stage publish --provenance`; a maintainer approves the staged version with 2FA in **Settings → Staged Packages** (npm requires this for every publish, including CI).
- Market index: `index.json` (format 1), generated by `node scripts/build-market-index.mjs --commit <sha>`, served from the raw URL above
- `npm pack --dry-run`: 527 files, 6.8 MB unpacked (skills, adapter, patch, manifests, licence, README)
- CI: `.github/workflows/test.yml` on every push; `.github/workflows/sync-upstream.yml` every six hours; `.github/workflows/publish.yml` on tags

The bundle needs no setup beyond `dsh plugin add` and a session on preset `compound`.

## License

MIT. CE content is Every's work, unmodified; this package is unofficial.
