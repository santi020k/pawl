---
"@santi020k/pawl": minor
---

Freeze the baseline format.

- New `@santi020k/pawl/baseline.schema.json` (`pawl.baseline.schema.json` in the package): the JSON schema of `.pawl/baseline.json`. The format is frozen from this release: every later release reads a baseline an earlier one wrote, and keeps allowing the same findings. Pawl's tests hold baselines written by every release since 0.1.0.

Nothing breaks: the schema is an addition, and pawl reads and writes `.pawl/baseline.json` as before.
