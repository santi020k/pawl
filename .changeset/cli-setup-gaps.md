---
"@santi020k/pawl": minor
---

Say when packs do nothing, keep config backups out of git, and check only the root files of a workspace.

- **Packs that do not run.** When the policy names `packs` but ESLint does not run, because the policy sets `engine: 'biome'` (Biome only) or the repo has no flat ESLint config, `pawl check` and `pawl fix` report the setup problem `packs-inactive`, `pawl sync` and `pawl init` note it, and `pawl doctor` lists the packs on a `Packs` line, as a coverage note and in `inactivePacks` of `--format json`, without failing. It is a warning: the exit code does not change, except with `--ci`, which fails on any setup drift.
- **Config backups.** `pawl init`, and `pawl sync` once it keeps backups in `.pawl/backups/`, add `.pawl/backups/` to the root `.gitignore`. Pawl appends that one line only when no line covers it yet, leaves every other line as it is, and leaves a `.gitignore` that takes `.pawl` back in alone with a note.
- **`--scope root`.** `pawl check --scope root` and `pawl fix --scope root` look only at the files outside every workspace package (from `pnpm-workspace.yaml` and the `workspaces` of `package.json`), such as root scripts and config that can be checked before any package is built. The scope narrows `--changed`, `--since` and a list of files too. The library takes it as `check({ scope: 'root' })`.

Migration: a policy with `engine: 'biome'` and `packs` now fails `pawl check --ci` with `packs-inactive`. Remove `engine` and keep an `eslint.config.js` to run the packs next to Biome, or remove the packs. A program that reads the JSON report with an older `readCheckReport` refuses the new setup code; update pawl there too.
