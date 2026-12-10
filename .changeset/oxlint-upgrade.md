---
"@santi020k/pawl": minor
---

Record fingerprints of the inputs and contents of the Biome, Oxlint and Prettier configs and Biome guard files Pawl generates. After a compatible Pawl update, checks can use those files until the next sync. Conflicting edits to managed settings and changes to policy inputs still produce a setup diagnostic when the config is stale. Older ownership records continue to work and gain the fingerprints the next time Pawl writes the corresponding files.
