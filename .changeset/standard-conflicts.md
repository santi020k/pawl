---
"@santi020k/pawl": patch
---

Resolve rules of the standard that contradicted each other or misfired.

- `void promise` works for a promise started on purpose. `@typescript-eslint/no-floating-promises` already accepts it, but `no-void` (Biome's `complexity/noVoid`) rejected it. `no-void` now allows `void` as a statement (`allowAsStatement: true`) under ESLint and Oxlint, and the standard no longer turns on Biome's `noVoid`, which has no such option.
- `@typescript-eslint/prefer-nullish-coalescing` ignores strings (`ignorePrimitives: { string: true }`), as `@santi020k/eslint-config-basic` did: `label || 'Untitled'` replaces an empty string on purpose. The option also reaches the level the TypeScript pack's preset gives the rule.
- `@typescript-eslint/consistent-type-imports` keeps `import type` for an import of types only. Biome's `useImportType` now uses `style: 'auto'` instead of `inlineType`, and ESLint's fix uses `separate-type-imports`. Under `verbatimModuleSyntax`, `import { type X } from 'mod'` still loads `mod` at runtime.
- Vitest's and Jest's ESLint and Oxlint rules, such as `vitest/no-import-node-test` and `vitest/expect-expect`, leave `node:test` suites alone. Pawl finds the test files that import `node:test` when the repo depends on Vitest or Jest. A runner named in `testRunners` still gets exactly its files, and `testRunners.node` takes the place of detection.
- In a monorepo, a pack the policy names in `packs`, such as `next`, runs only in the workspace packages whose `package.json` depends on its framework, as a pack that switches on by itself already did. It stays repo-wide when the root depends on the framework or no package does.

Migration: remove workarounds that are now the default, such as `options: { '@typescript-eslint/prefer-nullish-coalescing': [{ ignorePrimitives: { string: true } }] }`, `biomeOptions: { 'biome:style/useImportType': { style: 'auto' } }`, a `testRunners.node` entry that only lists `node:test` files, and an override that turns `@next/next/no-img-element` off in packages that do not use Next. To keep rejecting every `void`, set `options: { 'no-void': [{ allowAsStatement: false }] }`, or turn on `biome:complexity/noVoid`. To keep inline `type` specifiers, set `biomeOptions: { '@typescript-eslint/consistent-type-imports': { style: 'inlineType' } }` and the matching ESLint `fixStyle`.
