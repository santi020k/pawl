---
'@santi020k/pawl': minor
---

**Breaking policy behavior:** The last policy layer that specifies `strict` or `maxWarnings` wins. Projects that previously relied on an earlier layer enforcing strict mode or a lower warning budget should put those settings in the final layer. Locked rules keep their minimum levels when strict mode changes.
