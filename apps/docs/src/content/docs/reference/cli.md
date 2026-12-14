---

title: CLI
description: "Every pawl command and option: init, check, fix, sync, upgrade, add, migrate, baseline, explain and doctor, with their flags, the output for people, coding agents and editors, and exit codes."
head: [{ tag: title, content: "CLI reference: every pawl command and option | pawl" }]
---

| Command               | What it does                                                   |
| --------------------- | -------------------------------------------------------------- |
| `pawl init`           | Set up this repo                                               |
| `pawl check [files]`  | Lint, check formatting and apply the ratchet                   |
| `pawl fix [files]`    | Apply safe fixes and format                                    |
| `pawl sync`           | Rewrite engine config files from the policy                    |
| `pawl upgrade`        | Install the tool versions this pawl works with, then sync      |
| `pawl add <pack...>`  | Switch on optional packs and install their ESLint plugins      |
| `pawl migrate`        | Turn an existing ESLint config into a pawl policy, then set up |
| `pawl baseline`       | Accept the current findings as the baseline                    |
| `pawl explain <rule>` | Show what a rule does and its level here                       |
| `pawl doctor`         | Check the setup and the tool versions                          |

`pawl baseline` records the whole project. To inspect findings on specific files or a branch before recording a baseline, run `pawl check [files]` or `pawl check --since <ref>`.

## Options for check and fix

| Option               | Meaning                                                                                           |
| -------------------- | ------------------------------------------------------------------------------------------------- |
| `--changed`          | Only files changed against HEAD, plus untracked ones; in a commit's hook, the files of the commit |
| `--since <ref>`      | Only files changed since the branch left `<ref>`, such as `origin/main`                           |
| `--scope <scope>`    | `all` (default), or `root`: only files outside every workspace package                            |
| `--format <kind>`    | `pretty`, `agent`, `editor`, `github`, `sarif` or `json`; see [Output](#output)                   |
| `--ci`               | Also fail when the setup has drifted from the policy                                              |
| `--max-warnings <n>` | Fail when there are more than `n` new warnings                                                    |
| `--eslint-cache`     | Opt into the [deterministic ESLint cache](/guide/speed/#cache-eslint-checks); disabled by default |
| `--verbose`          | Show the engine commands that ran                                                                 |
| `--hook`             | For a coding agent's hooks: after an edit, before a tool and when it stops; see below             |

`[files]` are files and folders, each relative to the folder you start pawl in or absolute, as lint-staged passes them; a folder stands for every file in it, and a path outside the project is left out. Started in a folder with no pawl policy, baseline or engine config of its own, such as a package of a monorepo or `src`, `check`, `fix`, `baseline`, `sync`, `upgrade`, `add` and `doctor` run from the nearest folder above it in the same git repository that has one, so `pawl check` there checks the whole repo and `pawl check .` that folder only. Outside a git repository nothing can say what changed, so `--changed` checks every file. While git runs the hooks of a commit, `--changed` takes the files the commit changes: an untracked file, or a change that is not staged, cannot stop the commit. Use `--since` on its own or with `--scope`. Combining it with `--changed` or explicit paths is a usage error; see [Only what a pull request changed](/guide/ci/#only-what-a-pull-request-changed). With `--since`, the check also fails with `pawl/no-baseline-growth` when `.pawl/baseline.json` allows more than it does where the branch left `<ref>`, unless a commit on the branch has a `Pawl-Baseline: accept` trailer; see [A baseline that allows more](/guide/ratchet/#a-baseline-that-allows-more). `--scope root` checks or fixes only the files outside every workspace package, such as root scripts and config, which need no package built first; it narrows `--changed`, `--since` and a list of files too, and in a repository with no workspace it is every file. See [Root files before the build](/guide/monorepos/#root-files-before-the-build). `--ci` is on automatically when the `CI` environment variable is set, as CI services set it; an empty value, `0` and `false` mean it is not. `--max-warnings` counts only warnings the baseline does not allow, and fails with exit code 1; when the policy sets [`maxWarnings`](/reference/config/#maxwarnings), the lower limit wins.

`pawl fix` checks with Biome that every file it changed still parses. A file a fix left unparsable is put back as it was before the fix, and reported as `pawl/fix-rolled-back` (error), with what Biome still finds in it; run `pawl check` again for the other engines' findings for it. The other files keep their fixes. Pawl keeps a copy of at most 64 MiB of files, byte for byte; a file past that which a fix breaks is not put back, and its `pawl/fix-rolled-back` error says to review the change with `git diff` and fix it by hand. See [A fix left a file unparsable](/guide/troubleshooting/#a-fix-left-a-file-unparsable).

`--hook` is for a coding agent's post-edit hook. Pawl reads the files the agent edited from the hook's input on stdin, fixes and checks those files only, and prints what is left in the shape that agent reads back. It always exits with 0 unless the check could not run; then it prints the problem to stderr and exits with 1, so the person sees it and the agent does not. It takes no list of files, `--changed`, `--since`, `--scope` or `--format`. See [Hooks that fix each edit](/guide/agents/#hooks-that-fix-each-edit).

In a stop hook, `--hook` checks every file the agent edited in the session, as the post-edit hook recorded them, and sends the agent back while new errors are left: at most three times in a row, and not again when a round changed nothing. See [A check before the agent finishes](/guide/agents/#a-check-before-the-agent-finishes).

In a hook before each tool, `PreToolUse` in Claude Code and Codex or Copilot's `preToolUse`, `check --hook` is the guard on the baseline. `init --agents` writes it for Claude Code and Codex; Copilot's works only in a hook you add yourself, because Copilot refuses every tool while a hook before it fails, as `npx --no pawl` does before the install. It reads the tool call from the hook's input and answers only when the call would change `.pawl/baseline.json`, the policy or an engine config, or run `pawl baseline`: Claude Code and Copilot ask you, and Codex refuses a change to the baseline. It loads no project and runs no engine, and always exits with 0. `fix --hook` does not read Copilot's input before a tool. See [A guard on what the check allows](/guide/agents/#a-guard-on-what-the-check-allows).

## Output

Pawl picks its output for whoever runs it. `--format` chooses one outright.

| Format   | For             | What it prints                                                                                                                                         |
| -------- | --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `pretty` | People          | In a terminal: each finding with the line of code it points at and how to fix it, then a summary. In a pipe or a log: the same facts as plain lines    |
| `agent`  | Coding agents   | One JSON line per finding, errors first, with a `fix` where pawl has one, and nothing when there is nothing to do; see [Coding agents](/guide/agents/) |
| `editor` | Code editors    | One `file:line:col: error: message [rule]` line per finding, the shape problem matchers, Vim and Emacs read; see [Editors](/guide/editors/)            |
| `github` | GitHub Actions  | An annotation per finding, on its line in the pull request, then the plain report for the log; see [CI](/guide/ci/#findings-on-the-pull-request)       |
| `sarif`  | Code scanning   | SARIF 2.1.0 with the new findings, for GitHub code scanning and other tools; see [CI](/guide/ci/#code-scanning-with-sarif)                             |
| `json`   | CI, other tools | The versioned [check report](/reference/report/) as one document                                                                                       |

Without `--format` or `PAWL_FORMAT`, a coding agent gets `agent`, a GitHub Actions job (`GITHUB_ACTIONS=true`) that no agent runs gets `github`, which prints the plain report after the annotations, and everyone else gets `pretty`. Before 0.6, GitHub Actions jobs got `pretty`; a step that reads what pawl prints should name its format. Pawl knows an agent by the variables agents set on the commands they run: `CLAUDECODE` for Claude Code, `CURSOR_AGENT` for Cursor, `CODEX_SANDBOX` and `CODEX_THREAD_ID` for Codex, `GEMINI_CLI` for Gemini CLI, and the ones Amp, Qwen Code, Augment, Cline, OpenCode and Antigravity set, as well as the shared `AGENT` and `AI_AGENT`. An agent also gets no colors, no spinners and no questions, in every command, and the package manager's output only when an install fails.

| Variable        | Effect                                                                                                                                                                                                 |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `PAWL_AGENT=0`  | A person is running pawl, whatever else is set, as when you type a command in an agent's own shell                                                                                                     |
| `PAWL_AGENT=1`  | An agent is running pawl                                                                                                                                                                               |
| `PAWL_FORMAT`   | The format when `--format` is not given, for a program that reads what pawl prints, such as [Quality](/guide/quality/) with `editor`. `PAWL_FORMAT=pretty` turns the annotations off in GitHub Actions |
| `NO_COLOR`      | No colors. The layout for people stays                                                                                                                                                                 |
| `FORCE_COLOR=1` | Colors, and the layout for people, even in a pipe                                                                                                                                                      |

In a terminal, `pawl` shows the commands, and `pawl <command> --help` or `pawl help <command>` shows that command's options and examples. A command or an option that is almost right gets a suggestion of the one you probably meant.

## Options for init

| Option               | Meaning                                                            |
| -------------------- | ------------------------------------------------------------------ |
| `--mode <mode>`      | `auto` (default), `keep` or `biome`                                |
| `--engine <name>`    | The linter: `biome`, `oxlint` or `eslint`                          |
| `--formatter <name>` | The formatter: `biome` or `prettier`                               |
| `--packs <a,b>`      | Optional packs to switch on                                        |
| `--yes`              | Accept the plan without asking                                     |
| `--dry-run`          | Show the plan and change nothing                                   |
| `--workflow`         | Add a GitHub Actions workflow: annotations and the doctor report   |
| `--agents`           | Set up coding agents: see below                                    |
| `--hooks`            | Add a pre-commit hook that checks changed files                    |
| `--no-baseline`      | Do not create or update a baseline; existing baselines still apply |
| `--no-editor`        | Skip editor settings and tasks                                     |
| `--no-install`       | Do not run the package manager                                     |

In a terminal, when no option says what to set up, `init` asks: how to set up the tools, then which of the editor, coding agents, a pre-commit hook and a GitHub workflow to add. The editor and coding agents start ticked. With `--yes`, or in CI or under a coding agent, it asks nothing and uses the options. The editor part is VS Code's settings, extension and tasks, and Zed's tasks where the repo has a `.zed` folder; see [Editors](/guide/editors/).

`--agents` adds hooks that fix each edit and hand back what is left, and send the agent back when it stops with errors left, for Claude Code, and for Cursor, Codex and Copilot where the repo uses them; a guard before each tool for Claude Code and Codex, which hands a change to the baseline, the policy or an engine config to you; instructions in `AGENTS.md`, with an import in `CLAUDE.md` and an entry in Gemini CLI's settings so those read them too; and a pawl skill. See [Coding agents](/guide/agents/#set-it-up).

## Options for doctor

| Option            | Meaning                      |
| ----------------- | ---------------------------- |
| `--format <kind>` | `pretty` (default) or `json` |

`--format json` prints the whole report as one document: the project, the policy, the tools, each tool's installed version against the versions pawl works with, the packs the files call for, the packs the policy names that do not run (`inactivePacks`), and the problems. See [Troubleshooting](/guide/troubleshooting/#pawl-doctor).

## Options for upgrade

| Option         | Meaning                                               |
| -------------- | ----------------------------------------------------- |
| `--dry-run`    | Show the tools it would install and change nothing    |
| `--no-install` | Do not run the package manager; only sync the configs |

`pawl upgrade` installs every tool that is installed and outside the versions this pawl works with, as `pawl doctor` reports them: Biome, Oxlint and `oxlint-tsgolint` at the exact version pawl is built for, and ESLint, Prettier, `typescript-eslint` and the plugins of the packs the policy names at the newest version of the major version they are on, such as `eslint@9`. A tool moves to a new major version only when its own has no version pawl takes, and the plan says so. In a workspace, each tool goes into the packages that declare it. It uses the project's package manager, and runs `pawl sync` once the new versions are in place. See [Upgrading](/guide/upgrade/). A tool that is not installed is left to `pawl add` or `pawl init`, and Node to you. It exits with 2 when the install fails, and with 0 otherwise.

## Other options

| Option            | Meaning             |
| ----------------- | ------------------- |
| `-y`              | The same as `--yes` |
| `-h`, `--help`    | Show the help       |
| `-v`, `--version` | Show the version    |

`--dry-run` also works with `add`, `migrate`, `sync` and `upgrade`, `--yes` with `migrate`, and `--no-install` with `add` and `upgrade`.

## Options for migrate

`migrate` takes the options for `init`, plus these migration options.

| Option                  | Meaning                                                                                                   |
| ----------------------- | --------------------------------------------------------------------------------------------------------- |
| `--format markdown`     | Print the full migration report to stdout with `--dry-run`                                                |
| `--keep-config`         | Write the policy and leave the ESLint config file alone                                                   |
| `--extends <policy>`    | Build on a policy package or file, and carry over only what differs from it                               |
| `--existing-files-only` | Compare rules on existing files. Skip stand-ins for scopes with no sample. Incompatible with `--extends`. |
| `--adopt-standard`      | Take pawl's levels where pawl runs the rule too; keep only what pawl would not enforce                    |

## Exit codes

| Code | Meaning                                                |
| ---- | ------------------------------------------------------ |
| 0    | No new errors                                          |
| 1    | New errors, or more new warnings than the limit allows |
| 2    | A setup problem                                        |
| 130  | Cancelled at a question; nothing was changed           |
