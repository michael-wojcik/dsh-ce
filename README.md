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
| **Everything else** | `skills/` is a byte-for-byte copy of upstream; the pinned commit and skill count live in [Provenance and sync](#provenance-and-sync) | verified by `diff -r` |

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

<!-- upstream-provenance:start -->
- Upstream: `EveryInc/compound-engineering-plugin` at `58772c33`, 39 skills.
<!-- upstream-provenance:end -->
- `skills/` is unmodified; `skills/ce-dsh-host` is ours. `upstream.sha256` pins every vendored file, and a test fails when one byte drifts.
- Re-sync against a CE checkout at the target commit:

```sh
node scripts/sync-upstream.mjs --from /path/to/compound-engineering --commit <sha> --dry-run
node scripts/sync-upstream.mjs --from /path/to/compound-engineering --commit <sha>
node --test test/*.test.mjs
```

The script preserves `skills/ce-dsh-host`, removes skills upstream deleted, regenerates `upstream.sha256`, and updates `upstream.json` and the generated README provenance above. The `sync-upstream` workflow runs every six hours against the latest CE release tag, validates, and updates one rolling PR. The pin may sit ahead of the latest release — it can track an upstream `main` commit newer than the newest release — so before syncing the workflow asks GitHub whether the release commit is a strict descendant of the pinned commit; if the pin is ahead it logs a notice and skips rather than downgrading, and sync resumes automatically with the first release that contains the pin.

## Automation

The pipeline is hands-off after the one-time npm trusted-publisher configuration described below. Releases publish directly from CI without per-release 2FA approval. Every workflow that runs npm installs the exact CLI version `npm@12.2.3` on Node 22 before its first npm command. Local npm is not pinned by this package; to verify with the same release, run `npx npm@12.2.3 ci` and `npx npm@12.2.3 test`. npm 12 enables its install-time protections by default: dependency lifecycle scripts and implicit node-gyp builds are blocked unless allowed, and git or remote dependencies are not fetched unless allowed. `dsh-ce` needs no allowlist: its only dependencies are the registry tarballs `js-yaml` and `argparse`, neither has install scripts, and the root `prepack` script runs only when this package is packed. Package-level allowlists are therefore intentionally absent rather than disabling the defaults.

The pipeline:

1. **Sync** — every six hours (and on dispatch): read the latest CE release tag, confirm with the GitHub compare API that the release commit is ahead of the pinned commit (skip with a notice if the pin is ahead, fail without syncing if it has diverged or the API cannot answer), sync, run `npm test` + `npm pack --dry-run`, push `sync/ce-latest`, open or update one PR, wait for the PR's checks, then merge.
2. **Release on merge** — every push to `main` runs a read-only `detect` job that asks GitHub which pull requests are associated with the pushed head commit. Only a commit that belongs to a merged PR (regardless of which files it touched, and for merge, squash, and rebase merges alike) enters the serialized `release` job (job-level concurrency group `release-on-merge`, `cancel-in-progress: false`, `queue: max`, so pending releases queue in FIFO order instead of replacing one another). It bumps the patch version, commits `release: X.Y.Z` carrying a `Release-Source: <sha>` trailer, creates the annotated tag `vX.Y.Z` recording the same source, and pushes `main` and the tag atomically; the tag push starts `publish.yml`, which publishes directly to npm. A rerun whose source merge commit already appears in a published release tag exits as already released without bumping again. Direct pushes, release commits, and bot commits such as Index latest are not associated with a merged PR, so they are skipped before entering the release queue.
3. **Index latest** — every 30 minutes: once npm's `latest` matches the package version, rebuild `index.json` and commit it.
4. **npm publication** — `publish.yml` authenticates to npm with GitHub OIDC and runs `npm publish --access public --provenance`. There is no staging queue or maintainer approval step. The job serializes publications, checks that the tagged version is the newest stable release tag, skips publishing a version npm already serves, and then verifies that the exact version and npm's `latest` tag point at the release. npm may accept the publish immediately while reporting that the package is still being processed; verification therefore polls until a ten-minute wall-clock deadline rather than treating an initial E404 as a failed release. Each lookup runs under an OS-level 20-second timeout (with a matching npm fetch timeout and no fetch retries), so a stuck lookup is terminated, and the verification step has a 12-minute hard timeout as a final backstop. Verification runs after a new publish and on already-published reruns. `--provenance` asks npm to attach a provenance attestation during publish; the verification steps check the served version and `latest`, not the registry's attestation record.
5. **App update** — still manual: Plugins shows Update available.

Steps 1–3 need a fine-grained PAT stored as `SYNC_TOKEN` with Contents read/write, Pull requests read/write, and Checks read. Without it, read-only runs stay green but any run that must push, tag, or merge fails with a message naming the missing secret.

`publish.yml` grants workflow-wide `contents: read` only. Its `test` job runs `npm ci` and `npm test` without `id-token: write` or an environment, so dependency code and tests cannot request a publishing identity. The separate `publish` job depends on `test`, runs in the GitHub environment `npm`, and alone receives `id-token: write`. It supplies no npm token environment variable: there is no stored npm token or long-lived npm secret. npm exchanges that job's short-lived GitHub OIDC identity for a short-lived publishing credential. Keeping `registry-url` on `setup-node` configures npm for the public registry. That action may create a placeholder `NODE_AUTH_TOKEN` in its generated `.npmrc`, but no real token is stored in the repository; npm 12 uses the OIDC exchange for the publish request. No additional workflow field is needed for OIDC.

The release checks are idempotent without a long-lived token. `npm view dsh-ce@$version version` detects a version npm already serves so a rerun skips `npm publish`. Only an explicit npm E404 report makes the workflow try to publish; authentication, registry, network, and unexpected-response failures stop the job first. E404 does not prove global absence — npm also uses it when the caller cannot see a resource — but an E404 for any other reason cannot produce a successful release because publication and verification still have to succeed. Both a new publish and an already-published rerun then poll until npm serves the exact version and its `latest` tag points at it. Polling has a 600-second wall-clock deadline with ten-second intervals (never sleeping past the deadline). A new attempt starts only while that window is open and can be cut off once it expires; an attempt already in progress may therefore finish up to two bounded lookups past the nominal deadline. Each lookup is wrapped in an OS-level 20-second timeout that kills the npm invocation, as well as a matching npm fetch timeout with no fetch retries; npm's own timeout is per request phase, so it is not relied on as the total bound. The verification step's 12-minute hard timeout is the final backstop. A version that never appears or a drifted `latest` tag fails before the report can claim success. If a rerun happens during the window where npm has accepted the first publish but still hides the version, the rerun's second publish is rejected by npm as a duplicate. The workflow recognizes only that explicit duplicate-version rejection as possibly already accepted; it then requires the same registry verification to pass before reporting success. Other publish failures still fail the job. A missing tag, a failed tag lookup, or a failed npm publish or verification fails the job. A tag that is not the newest stable release intentionally exits successfully with a notice: it is superseded and nothing is published. The report step always runs and reports success only for a verified new publish, a verified already-published version, a verified recovery after npm reported a duplicate publish, or a superseded tag; any other combination fails.

### One-time trusted publishing setup (owner)

The repository workflow does not configure npm's trusted-publisher relationship. For `dsh-ce`, the owner has replaced the original stage-publish-only relationship with direct publishing bound to the GitHub environment `npm`. A maintainer configures this once on npmjs.com under the `dsh-ce` package's **Settings → Trusted publishing**, or interactively with 2FA using npm 12.2.3:

```sh
npm trust github dsh-ce --file publish.yml --repo michael-wojcik/dsh-ce --env npm --allow-publish
```

Bind it to the GitHub repository `michael-wojcik/dsh-ce`, workflow filename `publish.yml`, and environment `npm`. Allow direct publish (`--allow-publish`); do not grant dist-tag management. Replace the old stage-only setting rather than adding a second publishing path. If an older stage-only setting exists, revoke it with `npm trust revoke dsh-ce --id=<id>` before creating the replacement. npm requires the first successful publish using a new trusted publisher to validate it within two days; if that window expires, delete the configuration and create it again.

Delete any now-unused `NPM_TOKEN` secret from the GitHub repository's Actions secrets and revoke or delete its underlying npm access token if nothing else uses it. No replacement npm secret is needed. `SYNC_TOKEN` is separate: it is a GitHub PAT for git operations and is not used to authenticate to npm. Once OIDC is working, the owner can also restrict the package's publishing access to disallow legacy tokens and remove any bypass-2FA granular access tokens as npm recommends; none of those registry settings are changed by this repository.

## Tests

```sh
node --test test/*.test.mjs
```

The suite covers 40 skills served (39 CE + adapter), the adapter's current DSH subagent and board contract, the complete Standard preset inventory and platform gates, single-owner model discovery, manual-only honouring, sync-gate decisions, workflow invariants, every vendored CE file matching `upstream.sha256`, and npm 12 direct trusted publishing with provenance and release-state guards.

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
- npm: [`dsh-ce`](https://www.npmjs.com/package/dsh-ce) is published. The tag workflow runs npm 12.2.3 and publishes directly with `npm publish --access public --provenance`, authenticated by GitHub OIDC trusted publishing in environment `npm` with no stored long-lived npm publish token. The one-time owner configuration is in place, so releases need no manual approval.
- Market index: `index.json` (format 1), generated by `node scripts/build-market-index.mjs --commit <sha>`, served from the raw URL above
- `npm pack --dry-run`: 527 files, 6.8 MB unpacked (skills, adapter, patch, manifests, licence, README)
- CI: `.github/workflows/test.yml` on every push; `.github/workflows/sync-upstream.yml` every six hours; `.github/workflows/publish.yml` on tags, using GitHub OIDC for direct npm publishing

The bundle needs no setup beyond `dsh plugin add` and a session on preset `compound`.

## License

MIT. CE content is Every's work, unmodified; this package is unofficial.
