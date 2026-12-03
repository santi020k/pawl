---
"@santi020k/pawl": minor
---

`pawl check` keeps passing after a pawl update you have not synced yet.

- A config file still as an earlier release wrote it, from the same policy and project, is now `config-outdated`: a warning that does not fail the check, with `--ci` or in CI either. The check runs with the file as it is. `pawl sync` brings it up to date when you want it to. Before, every file the update wrote differently failed CI with exit code 2 until you ran `pawl sync`.
- `pawl sync` and `pawl init` write `.pawl/generated.json`: which pawl wrote each config file, a hash of it, and a fingerprint of the policy and the project it was written from. Commit it with the config files. A repo last synced by an earlier release has none yet, so a file the next update changes fails CI as before: run `pawl sync` once on this release and commit what it writes.
- A config file someone edited, or one a change to the policy or the project left behind, still fails CI with exit code 2, as `biome-config-stale`, `oxlint-config-stale` or `prettier-config-stale`. So does any file when `.pawl/generated.json` is missing, unreadable, or not a plain file in a plain `.pawl` folder inside the project.
- `sync --dry-run` and `init --dry-run` list `.pawl/generated.json` among the files they write. `sync` and `init` refuse, with exit code 2, to write it through a `.pawl` folder that is a link or leads outside the project, or over a record that is a link.
- `pawl doctor` lists `config-outdated` as a warning, not a problem, so the doctor step of the workflow `init --workflow` writes keeps passing too.
- The guard for coding agents asks you before a change to `.pawl/generated.json`, since the record decides whether a config file passes in CI.

For programs that use the API: `SetupIssue['code']` has a new value, `'config-outdated'`, and `exitCode(result, true)` returns 0 when it is the only setup problem. A `switch` over setup codes that must cover every value needs a case for it. `readCheckReport` from an earlier release refuses a report with the new code, as it does any setup code it does not know: read reports with this release or a later one.
