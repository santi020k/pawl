---
"@santi020k/pawl": minor
---

Compare TypeScript declaration files during ESLint migration so rules specific to declarations carry over in large scoped configurations.

Stop expanding ignore patterns once they exceed the migration limit and report them for manual review.

Add `pawl migrate --existing-files-only` to compare the old config on existing project files and skip stand-ins for future scopes. The default still compares both. This addition is backward compatible.

Finish first-time migrations when Pawl is running from outside the project. Setup now reuses the migrated policy before installing local dependencies and lists each missing rule and plugin requirement once.

Publish the baseline JSON schema at `@santi020k/pawl/baseline.schema.json` for editors and tools.

Keep TypeScript's empty-function rule independent of ESLint's empty-block rule during migration. Policies that used `@typescript-eslint/no-empty-function` to configure empty blocks should set `no-empty` explicitly.

Try package-specific overrides when a broader migration override has no effect. The migration report now identifies pairs of rules and files with a lower severity or different options.
