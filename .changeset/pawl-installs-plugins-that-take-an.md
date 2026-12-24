---
"@santi020k/pawl": patch
---

`pawl migrate`, `pawl add` and `pawl init` install a plugin version that takes the project's TypeScript or ESLint. On TypeScript 5 that is `@vitest/eslint-plugin` 1.6.27, since 1.6.28 needs TypeScript 6, and on ESLint 9 it is `eslint-plugin-astro` 1.7.0, since 2.0.0 needs ESLint 10. npm stopped the install before.
