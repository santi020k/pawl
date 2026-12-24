<p align="center">
  <a href="https://pawl.santi020k.com/">
    <img src="apps/docs/public/favicon.svg" alt="Pawl ratchet wheel" width="96">
  </a>
</p>

<h1 align="center">Pawl</h1>

<p align="center"><strong>Catch new lint errors and weaker tests without fixing the entire backlog first.</strong></p>

<p align="center">
  <a href="https://www.npmjs.com/package/@santi020k/pawl"><img src="https://img.shields.io/npm/v/@santi020k/pawl?label=npm&amp;color=bcf34f&amp;labelColor=14231d" alt="npm version"></a>
  <a href="https://github.com/santi020k/pawl/actions/workflows/ci.yml"><img src="https://github.com/santi020k/pawl/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI on main"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-bcf34f?labelColor=14231d" alt="MIT license"></a>
</p>

<p align="center">
  <a href="https://pawl.santi020k.com/">Website</a> ·
  <a href="https://pawl.santi020k.com/guide/getting-started/">Getting started</a> ·
  <a href="https://pawl.santi020k.com/reference/cli/">CLI</a> ·
  <a href="https://pawl.santi020k.com/reference/rules/">Rules</a> ·
  <a href="https://pawl.santi020k.com/changelog/">Changelog</a>
</p>

Pawl runs your JavaScript and TypeScript linter and formatter, then checks the results against a baseline. It also flags shortcuts a coding agent might take, like skipping a failing test or silencing the linter.

## Quick start

Run this at your project root with **Node.js 22.18 or later**.

```sh
npx @santi020k/pawl init
npx --no pawl check
```

In a terminal, `init` detects your stack and shows a plan before writing. Biome handles linting and formatting by default. You can also lint with Oxlint or ESLint and format with Prettier. Review and commit the generated config, dependency changes and `.pawl/baseline.json` together.

- **Preview the changes** with `npx @santi020k/pawl init --dry-run`.
- **Keep your current tools** with `npx @santi020k/pawl init --mode keep`.

## Coming from an ESLint config

Pawl replaces [`@santi020k/eslint-config-basic`](https://pawl.santi020k.com/guide/from-eslint-config/#from-eslint-config-basic) and [`@santi020k/eslint-config-santi020k`](https://pawl.santi020k.com/guide/from-eslint-config/#from-eslint-config-santi020k). The [guide for both](https://pawl.santi020k.com/guide/from-eslint-config/) covers what to remove, what to install, how options, rules and commands map, and what has no equivalent.

For any other ESLint flat config, `npx @santi020k/pawl migrate` writes a Pawl policy that keeps your rules. See [Coming from ESLint](https://pawl.santi020k.com/guide/migrate/).

## What fails a check?

Suppose `src/billing.ts` already has one loose comparison when you run `init`. That file passes. Now a pull request adds a second one.

```diff
 export const isFree = (price: number) => price == 0
+export const isPaid = (status: string) => status == 'paid'
```

Pawl counts findings **per file and rule**, so moving a line is fine. The second comparison takes this file over its limit. Pawl reports both locations because the baseline stores counts. Here’s the second one from a Biome run.

```text
src/billing.ts:2:50  error  biome   suspicious/noDoubleEquals
  Using == may be unsafe if you are relying on type coercion.
  The baseline allows 1 of these in this file; there are now 2.
```

Change the new comparison to `status === 'paid'` and the check passes. If you fix both, run `npx --no pawl baseline` after a clean check and review the diff. Commit the lower count to keep the error from coming back. That’s [the ratchet](https://pawl.santi020k.com/guide/ratchet/).

## Everyday commands

| Command                                        | What it does                                                |
| ---------------------------------------------- | ----------------------------------------------------------- |
| `npx --no pawl check --changed`                | Check your changes against HEAD.                            |
| `npx --no pawl fix`                            | Apply safe fixes and format files.                          |
| `npx --no pawl check --ci --since origin/main` | Check the branch and flag increases in the baseline.        |
| `npx --no pawl explain no-console`             | See what a rule checks and how your project sets its level. |
| `npx --no pawl doctor`                         | Check installed tools, config and rule coverage.            |

New errors fail the check. Warnings pass by default. Use `--max-warnings 0` to fail on new warnings too. A tool that fails to run produces a setup error with exit code 2.

## Guides

- **[Coding agents](https://pawl.santi020k.com/guide/agents/)** get one JSON line per finding, with a suggested fix when available. The optional [Codex and Claude Code plugin](plugins/pawl/README.md) teaches agents the CLI workflow.
- **[GitHub Actions](https://pawl.santi020k.com/guide/ci/)** can annotate pull requests. Use `init --workflow` to generate a workflow, or add the check to your existing CI.
- **[Shared policies](https://pawl.santi020k.com/guide/policy/)** let teams lock rules across repos. [Monorepos](https://pawl.santi020k.com/guide/monorepos/) can apply React and Vue rules to different packages in one run.
- **[Guards and file checks](https://pawl.santi020k.com/guide/guards/)** flag unpinned Docker images and empty Markdown links. With Biome or ESLint, Pawl also catches API keys written directly in AI SDK calls.
- **[Rust, Swift and Kotlin](https://pawl.santi020k.com/guide/languages/)** can share the baseline using their own tools and project configuration.

## In this repository

| Project                                                    | Purpose                                                                                                                  |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| [`@santi020k/pawl`](packages/pawl/README.md)               | The CLI and [TypeScript API](https://pawl.santi020k.com/reference/api/). The core package has zero runtime dependencies. |
| [`@santi020k/pawl-policy`](packages/pawl-policy/README.md) | Santiago Molina’s strict policy, including locked rules and the ESLint toolkit.                                          |
| [`@santi020k/pawl-eslint`](packages/pawl-eslint/README.md) | ESLint, typescript-eslint and plugins for common [rule packs](https://pawl.santi020k.com/guide/packs/).                  |
| [`apps/docs`](apps/docs/README.md)                         | The website and documentation, built with Site v1, Astro Starlight and Lumen UI.                                         |

See the [versioning policy](https://pawl.santi020k.com/reference/versioning/) for compatibility guarantees and the [eslint-config-basic comparison](docs/eslint-config-basic-comparison.md) for the original migration tables.

## Contributing

Follow the [setup instructions](CONTRIBUTING.md#setup) to install dependencies and Git hooks. Run `pnpm ok` to build, test and check the repo. Pawl checks its own code.

[Report a bug or request a feature](https://github.com/santi020k/pawl/issues/new/choose) · [Report a vulnerability privately](SECURITY.md) · [MIT license](LICENSE)
