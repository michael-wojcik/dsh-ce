# dsh-ce

[![Agents welcome](.github/agents-welcome.svg)](compound.yaml)

A DeepSeek Harness integration layer for [Compound Engineering](https://github.com/EveryInc/compound-engineering-plugin) (CE). CE's skills are vendored **unmodified** from upstream; everything DSH-specific lives in this package.

**Status:** public at [michael-wojcik/dsh-ce](https://github.com/michael-wojcik/dsh-ce) and published on npm as [`dsh-ce`](https://www.npmjs.com/package/dsh-ce). The preset-scoped catalog, reviewer spawning, session-query memory binding, and opt-in `team_task_*` coordination are verified in the desktop app. This release is aligned with DSH 0.4.0-alpha.1: the preset restores the complete Standard capability surface, and the orchestration adapter documents the subagent controls that runtime actually provides. Reviewer independence still needs a second configured provider.

## Verifying the composition without restarting the app

The app's own CLI and packages live in `app.asar`; extracting it gives a scratch runtime that can mount the bundle and report preset health:

```sh
npx @electron/asar extract /Applications/DeepSeek Harness.app/Contents/Resources/app.asar /tmp/dsh-asar/out
# scratch profile: bundles base + headless + dsh-ce, plus the preset registry row
DSH_HOME=/tmp/dsh-home node /tmp/dsh-asar/out/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js --profile verify "hello"
```

Without the registry row the preset reports `pending (waiting for service: agentPresets)`; with `@deepseek-ai/dsh-agent-preset-registry` mounted, `preset-compound` activates with no warning. That distinguishes "broken composition" from "the running Host has not reloaded".

## Preset maintenance

A preset's `config.plugins` list is a **full replacement** for the host plane, not an addition to it or an overlay on Standard. DSH's web bundle disables host-plane rows for capabilities that must run per Agent, so each preset mounts its own copy. The Compound Engineering preset therefore mirrors Standard's complete current list before adding its three CE rows.

That includes the ordinary tool surface (`/goal`, planning mode, web access, Cordis inspection, presentation, documents), background progress updates, platform-selected shell tools, skills supplied by the installed DSH, both subagent tools and their controls, and the compaction group that earlier releases also missed. The list is a versioned mirror: before widening `package.json`'s DSH engine range, diff the host's `presets/standard.patch.yml` against this file, copy any changed plugin configuration, and update `test/manifest.test.mjs`. The one intentional CE-specific override is `tool-subagent-control.config.interrupt: true` (Standard uses `false`), so CE's bounded dispatches can stop outstanding local work at their deadline. Its inventory pins every row in order, the platform and profile gates, that override, the single model-discovery owner, and the fact that `ce-team-tools` supplies only the shared board. Keeping one discovery owner matters: DSH permits only one `list_subagent_models` registration per tool scope, so `ce_reviewer` shares discovery with the general `subagent` tool rather than claiming it twice.

## Why this exists

CE is MIT, skills-only, and ships to fourteen hosts. Forking its prose is a maintenance tax paid per upstream release (the reference fork measured 11 conflicts, 2 new skills and 38 new dispatch sites after five weeks). This package keeps the content upstream and owns only the integration surface DSH provides:

| Pillar | Where it lives | Status |
| --- | --- | --- |
| **Preset-scoped skills** | bundle patch inserts preset `compound`; the provider and the skill tool mount inside it | **verified live**: CE session carried `ce-plan`/`ce-retro`/`ce-dsh-host`; a PTC session carried none |
| **Native cross-model reviewer** | preset child `ce_reviewer` (`@deepseek-ai/dsh-tool-subagent`, `modelSelection`) alongside the general fresh `subagent` tool and its model fields; discovery is owned by `tool-subagent` | **works live**: spawned a child and returned its report; `ce_reviewer` is a named route into the same runtime, not a second provider, and an independent peer needs a second configured route |
| **Harness-native memory and state** | adapter overrides `ce-compound`'s session-history step with `session_search`/`session_event_search`, forbids the bundled decoders, maps phases to `team_task_*`, workspaces to `create_worktree`, PRs to Forge | **verified live**: memory answer matched the adapter; with Team mode on, the root gets the four `team_task_*` tools and ordinary subagents still work with Team mode off |
| **Everything else** | `skills/` is a byte-for-byte copy of upstream at `b36a974c` | verified by `diff -r` |

## Install

From GitHub:

```sh
dsh plugin --profile web add git+https://github.com/michael-wojcik/dsh-ce.git
```

From npm:

```sh
dsh plugin --profile web add dsh-ce
```

Or in the app: **Plugins → Add plugin**, paste either spec (or an absolute checkout path), then Enable. The preset `compound` appears in the composer's mode menu as **Compound Engineering**. Sessions on other presets see none of these skills.

To install from Discover, enable the experimental **Custom plugin indexes** plugin, add `https://raw.githubusercontent.com/michael-wojcik/dsh-ce/main/index.json`, and install the listed version.

## The reviewer

The preset mounts the general-purpose `subagent` and `subagent_fork` tools, their controls, and a named spawn tool `ce_reviewer`. All three are instances of `@deepseek-ai/dsh-tool-subagent`; `ce_reviewer` is reserved for review by the adapter and does not create another provider or a technically narrower schema. Only the general `subagent` row owns `modelDiscovery`, which backs `list_subagent_models`. Model ids are returned only when a provider argument is supplied, and with one configured provider an independent peer is impossible. The adapter requires the model to say so rather than substituting the session model.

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

The pipeline is hands-off except for npm's 2FA approval. Every workflow that runs npm installs the exact CLI version `npm@12.2.3` on Node 22 before its first npm command. Local npm is not pinned by this package; to verify with the same release, run `npx npm@12.2.3 ci` and `npx npm@12.2.3 test`. npm 12 enables its install-time protections by default: dependency lifecycle scripts and implicit node-gyp builds are blocked unless allowed, and git or remote dependencies are not fetched unless allowed. `dsh-ce` needs no allowlist: its only dependencies are the registry tarballs `js-yaml` and `argparse`, neither has install scripts, and the root `prepack` script runs only when this package is packed. Package-level allowlists are therefore intentionally absent rather than disabling the defaults.

The pipeline:

1. **Sync** — every six hours (and on dispatch): read the latest CE release tag, confirm with the GitHub compare API that the release commit is ahead of the pinned commit (skip with a notice if the pin is ahead, fail without syncing if it has diverged or the API cannot answer), sync, run `npm test` + `npm pack --dry-run`, push `sync/ce-latest`, open or update one PR, wait for the PR's checks, then merge.
2. **Release on merge** — every push to `main` runs a read-only `detect` job that asks GitHub which pull requests are associated with the pushed head commit. Only a commit that belongs to a merged PR (regardless of which files it touched, and for merge, squash, and rebase merges alike) enters the serialized `release` job (job-level concurrency group `release-on-merge`, `cancel-in-progress: false`, `queue: max`, so pending releases queue in FIFO order instead of replacing one another). It bumps the patch version, commits `release: X.Y.Z` carrying a `Release-Source: <sha>` trailer, creates the annotated tag `vX.Y.Z` recording the same source, and pushes `main` and the tag atomically; the tag push starts `publish.yml`, which stages the npm publish with provenance. A rerun whose source merge commit already appears in a published release tag exits as already released without bumping again. Direct pushes, release commits, and bot commits such as Index latest are not associated with a merged PR, so they are skipped before entering the release queue.
3. **Index latest** — every 30 minutes: once npm's `latest` matches the package version, rebuild `index.json` and commit it.
4. **npm staging and approval** — `publish.yml` authenticates to npm with GitHub OIDC and stages with provenance; a maintainer still approves the staged version with 2FA in **Settings → Staged Packages**.
5. **App update** — still manual: Plugins shows Update available.

Steps 1–3 need a fine-grained PAT stored as `SYNC_TOKEN` with Contents read/write, Pull requests read/write, and Checks read. Without it, read-only runs stay green but any run that must push, tag, or merge fails with a message naming the missing secret.

`publish.yml` has `id-token: write` and supplies no npm token environment variable. It never runs direct `npm publish`; its only npm authentication is the short-lived token exchanged from GitHub's OIDC identity for `npm stage publish`. Keeping `registry-url` on `setup-node` configures npm for the public registry. That action can export a placeholder `NODE_AUTH_TOKEN` for its generated `.npmrc`, but it is not a credential: npm 12 performs the OIDC exchange before checking registry credentials and replaces the token for the staging request. No additional workflow field is needed for OIDC.

The release-state check remains idempotent without a long-lived token. `npm view dsh-ce@$version version` detects an already-published version and skips staging. A staged-but-unapproved version is not in public metadata, and OIDC trust tokens may run `npm stage publish` but cannot run `npm stage list` (which requires interactive authentication). The workflow therefore attempts staging for an unpublished version and treats only the registry's exact duplicate-version `E409` conflict line (`Cannot stage previously published version` or `Cannot publish over previously staged version`, with or without a trailing period) as proof that npm already records the version, recording the neutral state `already-exists` and exiting successfully. Those conflicts mean the version is already staged, already published, or still processing, so the workflow does not claim it is awaiting approval; check npm **Settings → Staged Packages** or `npm view dsh-ce@<version>`. Any other conflict or error fails the job.

### One-time trusted publishing setup (owner)

The workflow is ready for OIDC, but **this repository change does not configure npm's trusted-publisher relationship**. The owner configured it out-of-band during rollout on 2026-12-23, stage publish only. To inspect or recreate it, a maintainer configures it on npmjs.com under the `dsh-ce` package's **Settings → Trusted publishing**, or interactively with 2FA using npm 12.2.3:

```sh
npm trust github dsh-ce --file publish.yml --repo michael-wojcik/dsh-ce --allow-stage-publish
```

Bind it to the GitHub repository `michael-wojcik/dsh-ce` and workflow filename `publish.yml`, with no environment. Allow staged publishing only; do not grant direct publish (`--allow-publish`) or dist-tag management. npm requires the first successful publish using a new trusted publisher to validate it within two days; if that window expires, delete the configuration and create it again.

After the first successful OIDC staging run, delete the now-unused `NPM_TOKEN` secret from the GitHub repository's Actions secrets and revoke or delete its underlying npm access token if nothing else uses it. No replacement npm secret is needed. `SYNC_TOKEN` is separate: it is a GitHub PAT for git operations and is not used to authenticate to npm. Once OIDC is working, the owner can also restrict the package's publishing access to disallow legacy tokens and remove any bypass-2FA granular access tokens as npm recommends; none of those registry settings are changed by this repository.

## Tests

```sh
node --test test/*.test.mjs
```

The suite covers 40 skills served (39 CE + adapter), the adapter's current DSH subagent and board contract, the complete Standard preset inventory and platform gates, single-owner model discovery, manual-only honouring, sync-gate decisions, workflow invariants, every vendored CE file matching `upstream.sha256`, and npm 12/OIDC staging.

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
- npm: [`dsh-ce`](https://www.npmjs.com/package/dsh-ce) is published. The tag workflow runs npm 12.2.3 and stages with `npm stage publish --provenance --access public`, authenticated by GitHub OIDC trusted publishing with no stored long-lived npm publish token; a maintainer approves the staged version with 2FA in **Settings → Staged Packages** (npm requires this for every publish, including CI).
- Market index: `index.json` (format 1), generated by `node scripts/build-market-index.mjs --commit <sha>`, served from the raw URL above
- `npm pack --dry-run`: 527 files, 6.8 MB unpacked (skills, adapter, patch, manifests, licence, README)
- CI: `.github/workflows/test.yml` on every push; `.github/workflows/sync-upstream.yml` every six hours; `.github/workflows/publish.yml` on tags, using GitHub OIDC for npm staging

The bundle needs no setup beyond `dsh plugin add` and a session on preset `compound`.

## License

MIT. CE content is Every's work, unmodified; this package is unofficial.
