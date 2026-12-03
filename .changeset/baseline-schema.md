---
"@santi020k/pawl": minor
---

Freeze the baseline format.

- New `@santi020k/pawl/baseline.schema.json` (`pawl.baseline.schema.json` in the package): the JSON schema of `.pawl/baseline.json`. The format is frozen from this release: every later release reads a baseline an earlier one wrote, and keeps allowing the same findings. Pawl's tests hold baselines written by every release since 0.1.0.
- `pawl baseline` and `pawl init` now write a `$schema` line at the top of `.pawl/baseline.json`, naming the published schema, so an editor can check the file.

Nothing breaks. The next `pawl baseline` adds the `$schema` line, so the file changes by that one line even when no count does. Pawl ignores the line, and every earlier release reads a baseline that has it.
