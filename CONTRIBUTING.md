# Contributing

Thank you for improving pawl. Read [AGENTS.md](AGENTS.md) first: it holds the rules of the codebase.

## Setup

Use Node.js 22.18 or newer and pnpm (the version in `packageManager`):

```sh
pnpm install
pnpm hooks:install   # commit-msg, pre-commit and pre-push hooks, run by Quality
pnpm ok              # the full gate CI runs
```

The hooks come from [`quality.yml`](quality.yml) and need the [Quality CLI](https://github.com/santi020k/quality).

## Santiago-owned tools

| Tool         | Use in this repository                                                                                                                                                                          |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Lumen UI     | Landing-page components and semantic tokens in `apps/docs`.                                                                                                                                     |
| OG           | Social-card generation, metadata and JSON-LD; `pnpm docs:build` generates the cards, and `pnpm --filter @santi020k/pawl-docs run audit` checks the built site. CI and deployment run the audit. |
| Astro Doctor | `pnpm --filter @santi020k/pawl-docs run doctor`, also run in CI.                                                                                                                                |
| Quality      | Git hooks and the repository-check task in `quality.yml`, plus the shared pnpm setup action in CI. `pnpm ok` remains the canonical gate.                                                        |
| Commitprompt | `pnpm commit` and commit-message validation through the Quality hook.                                                                                                                           |
| Dep Beacon   | Recommended in `.vscode/extensions.json` for dependency versions, pnpm catalogs and OSV findings in the editor.                                                                                 |

In VS Code, install the recommended [Dep Beacon extension](https://marketplace.visualstudio.com/items?itemName=santi020k.vscode-dep-beacon), then open `package.json` or `pnpm-workspace.yaml`. In Zed, install Dep Beacon from the extension registry; it needs no project configuration. This is editor assistance, not a CI gate. Review updates before applying them and regenerate the lockfile with the repository's pnpm version. Keep Biome and Oxlint upgrades coordinated with the generated-file checks described in [AGENTS.md](AGENTS.md).

Pawl itself supplies this repository's lint policy, replacing ESLint Config Basic. The docs intentionally use their own Signal brand rather than the Santiago Theme. Auth is not needed for this public static site and CLI.

## Commits

Commits follow Conventional Commits. `pnpm commit` opens [Commitprompt](https://github.com/santi020k/commitprompt), and the `commit-msg` hook validates every message.

## Changesets

Run `pnpm changeset` for any user-visible change to `@santi020k/pawl`. Choose patch, minor or major by semantic versioning and describe the effect for users. Changes that do not affect the package can use the `skip-changelog` label instead. The `Changeset` workflow checks this, and is the only one that runs again when a label changes.

## Pull requests

Use a Conventional Commit title, keep changes focused and add tests for behavior changes. After changing a rule, the style or the Biome version, regenerate the presets and the rules page; `pnpm ok` fails if they are out of date.

`packages/pawl/api.md` is the public API of the package, generated from the built declarations by `pnpm --filter @santi020k/pawl run api` after a build. A pull request that changes an export, or a type an export refers to, changes that file: review the diff as an API change, and say in the changeset whether it breaks users. `pnpm ok` fails when the file is out of date.

## Engine canary

`.github/workflows/engine-canary.yml` runs every Monday and on demand. One job per group (Biome, Oxlint, ESLint with the fixture plugins, Prettier) moves that group to its newest versions that are at least a day old with `node scripts/canary.ts <group>`, regenerates the generated files and runs the tests: it is the upgrade a maintainer would make, tried before anyone asks for it. Two more jobs run `node scripts/check-pack-plugins.ts floor` and `latest`: every pack at once, in a new project, against its plugin at the oldest and the newest version its range allows. A plugin that lacks a rule or a preset the pack names, or crashes, fails the job. Run the same script locally after the build before changing a pack's range.

A failed canary blocks nothing. Fix the floor, the pack or the upgrade on a branch, as for any other change.

## Benchmarks

The [benchmarks page](https://pawl.santi020k.com/guide/benchmarks/) reads `apps/docs/src/data/benchmarks.json`, which `node scripts/bench.ts --write` measures after a build. Run it again when a change could move the numbers, such as a new scan or an engine upgrade, and before a release, on a quiet machine. Do not edit the numbers by hand; `scripts/bench.test.ts` checks that the file has every case.

## Releases

`@santi020k/pawl` and `@santi020k/pawl-policy` share one version. A release is a pull request from a `release/v<version>` branch into `main`; nothing else changes a version, and CI refuses a version change on any other branch.

1. Start from an up-to-date `main` and create the branch. Changesets decides the version: run `pnpm changeset status` to see it, then `git switch -c release/v<version>`.
2. Run `pnpm version-packages`. It consumes the changesets and writes the versions, the changelogs and the lockfile. It needs a `GITHUB_TOKEN` to link pull requests in the changelog. Commit the result.
3. Run `pnpm release:check`, then push the branch and open the pull request with `gh pr create --template release.md`. CI runs the same check: the branch name, every package version and the changelogs must agree, no changeset may be left, and the version must be new on npm and untagged.
4. Merge the pull request. `.github/workflows/release.yml` runs on `main`: it validates the repository, unless CI already passed on the pull request's head and the merged commit has exactly those files, publishes the versions npm does not have with provenance through trusted publishing, installs them from the registry, then creates the `v<version>` tag and the GitHub release on the merged commit. Last, it starts the docs deploy, so the [changelog page](https://pawl.santi020k.com/changelog/) shows the release with its date; the merge itself does not deploy the docs, so a release deploys them once. If the docs did not deploy, start the Release run again, or run `gh workflow run deploy-docs.yml --ref main`.
5. Check the release on npm and GitHub, then delete the release branch.

Work for the next version can start before the current one is out: create its `release/v<version>` branch early and open feature pull requests into it. CI checks those pull requests like the ones into `main`, and each still needs a changeset. Run `pnpm version-packages` on the branch only when the release is ready.

The workflow publishes only what is missing, so a failed run is fixed with "Re-run failed jobs" on that same run, which keeps the release commit. Do not merge anything else into `main` until the release run is green; the workflow refuses to release a later commit that carries new changesets. A published version or tag is never replaced: fix a bad release with a new version. To roll back, deprecate the version with `npm deprecate` and release a fix.

### What a release keeps

From 0.8.0 on, a release adds and fixes only: it keeps what the last release promised, as the [versioning page](apps/docs/src/content/docs/reference/versioning.md) describes. Only a major release from 1.0 on, such as 1.4.0 to 2.0.0, may break it, so 0.8.0, 0.9.0 and 1.0.0 may not. CI checks every pull request with the contract guard, and the release workflow checks again before it publishes. You can run it yourself:

```sh
node scripts/release.ts contract                              # against the release before this one
node scripts/release.ts contract release/v0.7.0               # against any ref
node scripts/release.ts contract --release release/v2.0.0     # for the release a branch goes into
```

It compares the working tree with the release before the one being made. That release is the version of `--release`, or of the release branch you are on; CI passes the release branch the pull request goes into, or else the one it is. The base is the newest release below that version: its `v<version>` tag, or, while it has no tag, its `release/v<version>` branch, yours before the one on origin, and the output says when the base is such a branch. A change that goes into no release branch is for the release after the version in `packages/pawl/package.json`, so that release is the base once it is tagged or has a branch. The guard needs the tags and the release branches: run `git fetch --tags origin` when it cannot find the release before. It fails, and lists every problem, when:

- The standard gets stricter: a rule turns on or rises from `off` to `warn` to `error`, in the default standard or under `strict: true`; a new rule, including one of pawl's own scans, does not start off in both; or a rule name, an alias or a pack that a policy can name is gone. A pack must not turn on in more places, by `auto` or by a new dependency in `when`, nor lay a new preset over its own, raise a level in `rules` or stop setting one below `error`; a new pack is fine unless it turns on by itself. Each version's own code works out its levels, so nursery rules, technology tags and guards count as the check sees them. A new guard is only a note: a minor release may add what a library retired, and its notes must name it.
- `@santi020k/pawl-policy` turns a rule on, raises a level, raises one for the files of an override, or locks a rule. Both versions of the policy are read by the working tree's pawl, so only the policy's own changes count.
- An export of `@santi020k/pawl` in `packages/pawl/api.md` is gone or is now exported as a type only, or a subpath a package exports is gone, such as a Biome preset (`./internal` aside). A declaration that changed is a note to check by hand.
- A key, an allowed value or a type of `pawl.config.schema.json` or `pawl.baseline.schema.json` is gone, a key became required, or an object that took any key is closed with `additionalProperties: false`.
- `CHECK_REPORT_VERSION` changed, or a command, a flag, a one-letter flag or a `--format` value is gone.
- A floor rose: the `engines.node` of a package, the oldest version of a peer dependency such as ESLint, typescript-eslint, Prettier or a plugin, or the oldest plugin version a pack takes. Biome and Oxlint are pinned, and a minor release may move a pin.

What it cannot judge alone, such as a changed declaration or a new pack that a dependency switches on, it prints as a note, and in GitHub Actions as an annotation of the run, so a passing run still shows it. For a major release from 1.0 on, it lists the same changes and passes: name each one in the release notes and in the [upgrade guide](apps/docs/src/content/docs/guide/upgrade.md).

A release pull request also runs every pack against its plugin at the oldest version the pack's range allows, the floors the versioning page promises: `pnpm --filter @santi020k/pawl run build`, then `node scripts/check-pack-plugins.ts floor`. The newest plugin versions stay in the weekly engine canary.

### Plugin stores at v1

Publish the Pawl agent plugin to the Claude and Codex stores as part of the Pawl v1.0.0 launch. The v0.5.0 release includes the shared skill, platform manifests and local marketplace installation; store submission and publication are deferred to v1.

When preparing v1:

- Validate both plugin manifests and test installation and the shared skill in both clients against the v1 CLI.
- Prepare the store listings, icon, installation instructions and required submission metadata from the reviewed release artifacts. Keep both plugin manifests on the same plugin version; the plugin version is independent of the CLI version.
- Recheck each store's current submission requirements and complete its submission and approval process as part of the launch. Record the submission status and any approval still pending in the release pull request.
- Verify that both public listings are available and that users can install and use them. Add the verified listing links to the plugin README and coding agents guide. A submitted or approved listing is not proof that it is publicly available.

Track this work in the v1 release pull request. Do not report store publication complete until both listings and installation flows have been verified. See [the plugin README](plugins/pawl/README.md) for the package and local validation commands.

### ESLint Config Basic and launch posts at v1

Alongside Pawl v1.0.0, release an update to `@santi020k/eslint-config-basic` recommending migration to Pawl as Santiago's next-generation linting tool. Publish launch posts on Medium and [santi020k.com](https://santi020k.com). The [v1 launch kit](docs/launch-v1/README.md) contains the announcement copy, article drafts, publication order and verification checklist.

Keep the ESLint Config Basic update focused on the recommendation and migration guidance; it does not imply automatic migration, package deprecation or removal of existing functionality. Prepare its version and release through that repository's normal process once Pawl v1 and its migration documentation are verified. Link both releases in the v1 release pull request.

### First release and setup

npm trusted publishing cannot create a package, so a new package gets a placeholder first: version `0.0.0`, published by hand, with only a `package.json` (its name and `repository`) and a README that says to install a real version. Do this right before the release pull request merges, because npm drops a trusted publisher that has not published within 2 days of being added:

1. Publish the placeholder of each new package with `npm publish --access public` from a temporary directory.
2. Add `release.yml` as its trusted publisher, allowed to publish: `npx npm@12 trust github <package> --repo santi020k/pawl --file release.yml --env npm --allow-publish`.
3. Merge. The Release run publishes the real version through trusted publishing, with provenance, which also validates the trusted publisher.
4. Deprecate the placeholder: `npm deprecate <package>@0.0.0 "Placeholder. Install 0.1.0 or later."`

If a Release run stops because a package is not on npm, do steps 1 and 2 for it, then choose "Re-run failed jobs" on that run.

The `npm` and `docs-production` environments on GitHub allow only the `main` branch; `docs-production` holds the Cloudflare secrets described in [apps/docs/README.md](apps/docs/README.md#deploy). Protect `main` so that it takes pull requests only and requires the CI checks: Required checks (Node 22) and (Node 24), Language tools (macOS), Windows and Pack plugins (floor), the list `REQUIRED_CHECKS` in `release.yml` keeps.

### The changelog page

The site's changelog is built from each package's `CHANGELOG.md`, the `v<version>` tags and the pending changesets, so it needs no step of its own: the changesets in a release are its notes. Write each changeset for the people who use pawl, since it is published as written. See [apps/docs/README.md](apps/docs/README.md#changelog).

## Secrets

Secrets live in Doppler, in the `pawl` project, never in the repository. The `prd` config holds what the docs deploy needs, `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`, and a Doppler sync writes them to the `docs-production` environment on GitHub. Change a secret in Doppler; a value edited in GitHub is overwritten by the next sync.

Publishing to npm needs no secret at all: it goes through trusted publishing.

Normal builds, checks and docs development need no secrets and run without Doppler. For work that needs secrets, install the [Doppler CLI](https://docs.doppler.com/docs/install-cli), then run these commands from the repository root:

```sh
doppler login --scope .
doppler setup --project pawl --config dev --no-interactive
doppler run -- pnpm docs:dev
```

[`doppler.yaml`](doppler.yaml) also selects `pawl/dev` when running interactive `doppler setup`. Scope the login and setup to each checkout; do not use `prd` for local development. Never commit a secret or an `.env` file, or print the injected environment.

### Deployment sync

Keep one GitHub Actions sync from Doppler `pawl/prd` to repository `santi020k/pawl`, environment `docs-production`. Sync `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` as secrets, not variables. The environment allows deployments from `main` only. The workflow consumes the synced secrets directly, so it needs no Doppler service token or CLI in CI, and the docs build does not receive Cloudflare credentials.

To verify the connection without revealing values:

1. In Doppler, open `pawl` → `prd` → **Config Syncs** and confirm the GitHub destination is `santi020k/pawl/docs-production` and the status is **In Sync**.
2. Run `gh secret list --repo santi020k/pawl --env docs-production` and confirm both Cloudflare names are present. This lists metadata only; it does not prove the values are valid.
3. Inspect the latest **Deploy Docs** run. Its initial check rejects missing credentials before installing dependencies or building; a successful Cloudflare deployment verifies that the credentials work.

If a sync fails, repair the existing connection and check its status before retrying the deployment. Keep the last working integration until its replacement has been verified. GitHub cannot return stored secret values, so do not delete a sync or its source secrets as a troubleshooting step. Changes to production secrets or their destination require explicit authorization.
