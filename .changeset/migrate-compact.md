---
"@santi020k/pawl": minor
---

`pawl migrate` compares rule options the way ESLint runs them, with the rule's own defaults filled in, so `[]` and `[{ allowX: false }]` no longer count as a difference when `allowX` defaults to false. A root level the policy sets that changes nothing for the files it was meant for, because pawl turns the rule off or renames it afterwards, is left out and named in the report, as overrides already were.
