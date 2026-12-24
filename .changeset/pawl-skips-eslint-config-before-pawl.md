---
"@santi020k/pawl": patch
---

Pawl skips `eslint.config.before-pawl.*`, the backup `pawl migrate` keeps. It still imports the old shared config, so `pawl check` failed once that package was removed.
