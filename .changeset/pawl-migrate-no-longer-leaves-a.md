---
"@santi020k/pawl": patch
---

`pawl migrate` no longer leaves a project it cannot check when the old config turns off a rule that its plugin has since removed, such as `@typescript-eslint/indent`. Turning a rule off in an override needs no plugin that has the rule.
