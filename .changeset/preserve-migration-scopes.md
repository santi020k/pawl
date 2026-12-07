---
'@santi020k/pawl': minor
---

Preserve supported ESLint flat-config file scopes during migration, including ordered rule levels and options from shared configs. Test and workspace exceptions remain scoped and apply to future files. The migration report lists the preserved scopes.

Migration now stops before writing when a scope cannot be represented safely. Convert legacy ESLint configurations to flat config with `@eslint/migrate-config` and review the result before running `pawl migrate`.
