---
'@santi020k/pawl': patch
---

`readCheckReport` accepts setup codes and engine names that a later 1.x release adds, instead of calling the report invalid. An unknown setup code is read through the process exit code: exit 2 is a setup problem, and any other exit code must still match the report, so an unknown code never turns a failed check into success. Setup codes and engine names must still look like `biome-missing` or `swift-format`.

This does not break users: every report that 1.0.0 accepted reads the same. A `switch` on `setup[].code`, `findings[].engine` or `engines` should have a default branch for names this release does not list.
