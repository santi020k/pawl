---
'@santi020k/pawl': minor
---

The package now has two entries, so it is clear which exports semantic versioning covers.

- `@santi020k/pawl` keeps what config files, policy packages and tools that run pawl use: `definePolicy`, `eslint`, `eslintPlan`, `eslintPlanFor`, `check`, `exitCode` and the exit codes, `formatJson`, `readCheckReport`, `defaultPolicy`, `loadPolicy`, `resolvePolicy`, `mergeLayers`, `effectiveRules`, the rule catalog (`RULES`, `getRule`, `findRule`, `canonicalName`, `GATED_TAGS`), `VERSION`, the formatter API for code generators (`formatFile`, `formatFiles`) and their types, including `GlobalsInput` and `GlobalAccess`. From 1.0, only a major release changes these.
- `@santi020k/pawl/internal` has the rest: the setup planners and `applyPlan`, detection, the engine configs, the baseline functions, the doctor, `explainRule`, the pack catalog, `satisfies`, `analyzeLintTraversal`, `analyzeTaskReachability` and the other output formats, including `format`. Any release may change them.

**Breaking:** code that imports one of the names that moved from `@santi020k/pawl` must import it from `@santi020k/pawl/internal`. Config files that use `definePolicy` or `eslint`, and the files `init` writes, need no change. The docs have a new [Versioning and support](https://pawl.santi020k.com/reference/versioning/) page with what 1.0 will keep stable.
