---
"@santi020k/pawl": minor
---

`pawl migrate` now migrates ESLint configs built with `defineConfig({ projects })` from `@santi020k/eslint-config-basic`, and other flat configs with `basePath` or local `ignores`, instead of stopping with "basePath and local ignores are not supported".

- An entry with a `basePath` becomes an override for that folder, and the ignores of a project folder's `.gitignore` become `ignore` patterns written from the root.
- What the policy can't say is left out instead of stopping the migration: scoped parser, globals, settings and processors, local ignores, scoped formatting rules, two names of one rule in one entry, and options that depend on the file. `.pawl/migration.md` lists each one under "Left out" with what to do, and `migrate` says the migration is partial.
- Repeated workspace entries are folded away, so each project keeps only the rules it changes.
- A config with more than 24 file-scoped entries is compared by its effect instead of replayed. `migrate` lints one file of each kind in each package with the old config and with pawl. It keeps only real differences, as root `rules` and a few overrides by package or kind of file, and checks that no sampled file ends up looser. The report counts what matched, what was kept and why.

- New `pawl migrate --adopt-standard` (`adoptStandard` in `planMigrate`) keeps only what pawl would not enforce. It takes pawl's standard where both run a rule at different levels, and for rules the old config turned off. The report lists the adopted rules. Without the flag, `migrate` behaves as before.
- An override that changes nothing, because pawl turns the rule off or renames it after the policy, is no longer written. The report names those rules.

Migration: nothing to change. If a migration was stopped by one of these errors before, run `pawl migrate` again and review the "Left out" section of the report.
