---
"@santi020k/pawl": patch
---

Reject unsupported dry runs before touching project files. A baseline requested with file paths, `--changed`, `--since` or `--scope` now exits with a usage error instead of recording the whole project.

Reject file scopes passed to project-wide setup commands before applying their plans.

Show the supported preview and installation flags in command-specific help for `sync` and `add`.
