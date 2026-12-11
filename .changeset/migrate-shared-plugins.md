---
"@santi020k/pawl": patch
---

Keep the plugins needed by migrated ESLint rules installed after removing the old shared config. Resolve nested rule names such as `n/no-unsupported-features/node-builtins` through the same namespace as ESLint. The optional plugin package list on the ESLint plan is backwards compatible.
