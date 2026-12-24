---
"@santi020k/pawl": patch
---

`pawl migrate --engine` and `--formatter` write the choice into the new policy. The command only printed a note asking you to add it, and until you did, `pawl check` ran Biome and reported its config as out of date.
