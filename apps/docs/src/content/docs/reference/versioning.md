---

title: Versioning and support
description: "What semantic versioning covers in pawl from 1.0: the CLI, the policy, the baseline, the reports and the API; how the standard changes between releases; and the Node.js, system and engine versions pawl supports."
head: [{ tag: title, content: "Versioning and support: what pawl keeps stable | pawl" }]
---

Pawl follows [semantic versioning](https://semver.org/). This page says what that covers: what a patch, a minor and a major release can change, how new rules arrive, and what pawl runs on. It is the promise pawl makes from 1.0.

:::caution[Before 1.0]
Until 1.0, a minor release, such as 0.6.0 to 0.7.0, may change anything on this page, and a patch release only fixes bugs. The [changelog](/changelog/) says what each release changed. From 0.8.0, minor releases already keep to this page: pawl's own CI compares each release's standard, API, config, reports and baseline with the release before it.
:::

## In short

| Release | What it can change                                                                                                      |
| ------- | ----------------------------------------------------------------------------------------------------------------------- |
| Patch   | Fixes a bug: a false positive, a crash, a wrong message. Never makes a rule report more.                                |
| Minor   | Adds something: a command, a flag, a policy key, a pack, a format, a rule that starts off. Breaks nothing on this page. |
| Major   | Anything on this page, with notes on how to move. New rules in the standard and stricter levels arrive here.            |

The range `init` writes for pawl, such as `^1.0.0`, takes minor and patch releases and stops at the next major.

## What a minor or patch release keeps

### The CLI

- Its commands and their flags. A flag can gain a value; none loses one.
- Its defaults, including the output format pawl picks on its own: `agent` for a coding agent, `github` in a GitHub Actions job and `pretty` at a terminal.
- Its exit codes: `0` when the check passes, `1` for findings and `2` for a setup problem, such as an engine that did not run.

### The policy

- The keys of `pawl.config.*` and their meaning, as [`@santi020k/pawl/schema.json`](/reference/config/) describes them. A new key can appear; a key does not change meaning or go away.
- How layers merge: what a repo's policy can change over the policy it extends, and that it cannot loosen a locked rule.
- Rule names, including the aliases a policy may use for them. A rule that is renamed keeps its old name as an alias.

### The files pawl reads

- `.pawl/baseline.json`, in the format [`@santi020k/pawl/baseline.schema.json`](/guide/ratchet/#the-baseline) describes. A baseline that one 1.x release writes, every later 1.x release reads, and it keeps allowing the same findings. Baselines written by 0.1 to 0.7 are read too, and pawl's tests hold one from each.
- The hooks `init` writes for Git and for coding agents keep working after an update. `init` may write them differently in a minor release; running it again updates them.

The files pawl generates, such as `biome.json`, `.oxlintrc.json` and `.pawl/rules/`, are pawl's to rewrite. Their contents are not covered, but after a minor or patch update, `pawl check` keeps passing on files an earlier 1.x release wrote, and reports them as `config-outdated`, a warning. It knows them from `.pawl/generated.json`, which `sync` and `init` write: commit it with them. A file someone edited still fails the check in CI. `pawl sync` brings them up to date when you want it to.

### The reports

- The [JSON report](/reference/report/) of `--format json`, identified by `reportVersion: 1`. Fields can be added; none is removed or changes meaning.
- `--format sarif` stays SARIF 2.1.0, and `--format github` stays GitHub Actions workflow commands.
- `--format editor` keeps its one-line-per-finding shape, so the problem matchers of editors keep working.

`--format pretty` and `--format agent` are written to be read, by a person and by a coding agent. Their wording and layout may change in a minor release to read better. Parse `--format json` instead.

### The API

- The exports of `@santi020k/pawl`, listed with their declarations in [`api.md`](https://github.com/santi020k/pawl/blob/main/packages/pawl/api.md). See [API](/reference/api/).
- The Biome presets: `@santi020k/pawl/biome` and `@santi020k/pawl/biome/<technology>`.

`@santi020k/pawl/internal` is not covered. Any release, a patch included, may change or remove what it exports.

## How the standard changes

The standard is the set of rules the default policy turns on, at their levels, together with the stricter levels `strict: true` picks. A check that passes keeps passing across minor and patch releases, with the same code, the same policy and the same engine versions:

- A minor release can add a rule to the catalog. It starts off, in the standard and under `strict`. Turn it on by name in your policy to use it before the next major.
- A rule that pawl implements itself, such as the ratchet's rules or the hidden-character scan, does not start to report more in a minor release. A fix that makes it find more waits for a major. A fix that removes a false positive can ship in a patch.
- A [guard](/guide/guards/) follows what its library does. When a library retires an API or an SDK, a minor release can add it to that library's guard, and the release notes name it, because writing new code against a retired API is the mistake the guard exists to stop.
- A major release can turn rules on, raise levels and remove rules. Its notes list each change, and [Upgrading](/guide/upgrade/) covers the move.

`@santi020k/pawl-policy` shares pawl's version and follows the same rules: a minor release of it does not turn a rule on, raise a level or lock a rule.

## Engines and plugins

Pawl runs the engines and plugins the project installs, so the project's lockfile decides when their results change.

- Biome and Oxlint are pinned exactly, because pawl reads reports their makers may change between releases. A minor release of pawl may move a pin. Your installed version keeps working until you choose to upgrade; [`pawl upgrade`](/guide/upgrade/) installs the new one and syncs the files pawl writes. The release notes say what the new version reports.
- ESLint, `typescript-eslint`, Prettier and each pack's plugin take a range. A minor release does not raise the oldest version pawl works with, unless that version never worked with the standard: a floor that was wrong is a bug, and its fix says so.
- A pack runs its plugin's own presets, which change on the plugin's schedule. Read the plugin's notes when you upgrade it.

## What pawl runs on

- **Node.js**: the release lines in active or maintenance long-term support, from the version in `engines` (`>=22.18.0` today). Pawl's CI runs every change on Node 22 and 24. Dropping a Node.js line happens only in a major release, and only after that line reaches its end of life.
- **Systems**: Linux, macOS and Windows. Pawl's CI runs every change on each of them.
- **Package managers**: npm, pnpm, Yarn and Bun, for `init`, `upgrade` and the commands pawl writes.

## Deprecations and support

Before a major release removes something on this page, a minor release deprecates it: the CLI warns where it is used, and the notes say what to use instead.

Fixes go to the newest release line. A release that breaks something this page covers by mistake is a bug, and a patch release puts it back.

The agent plugin for Claude Code and Codex has its own version, separate from the CLI's.
