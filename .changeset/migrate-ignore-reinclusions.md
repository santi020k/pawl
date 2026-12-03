---
"@santi020k/pawl": patch
---

`pawl migrate` keeps the `!` re-inclusions of the old config's ignores, in order, instead of dropping them. Before, `generated/**/*` then `!generated/keep.js` migrated as `generated` alone, so pawl skipped `keep.js`, which ESLint checked. A re-inclusion ESLint ignores, because an earlier pattern skips the whole folder, as `vendor/**` does for `!vendor/own.js`, is left out as before.
