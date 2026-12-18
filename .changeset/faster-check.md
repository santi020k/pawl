---
'@santi020k/pawl': patch
---

`pawl check` is faster: on pawl's own repository it takes about 40% less time. Its own scans, the count of tests and the search for comments that switch checks off now run while the engines do, in place of after them; a fix still waits for the engines, since they write the files. The check starts Biome's native binary directly, as `formatFiles` already did, without starting Node for Biome's launcher; it runs the launcher when `BIOME_BINARY` is set, and when the only binary in reach is not of the launcher's own version, which `formatFiles` now checks too. Detection reads only the test files that spell `node:test` for an import of it, and the hidden-character scan skips text that is all ASCII. Nothing a check reports changes.
