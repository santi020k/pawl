---
"@santi020k/pawl": patch
---

`pawl migrate` adds the backup it keeps, `eslint.config.before-pawl.js`, to `ignore` in the new policy. The backup still imports the old shared config, so `pawl check` failed once that package was removed.
