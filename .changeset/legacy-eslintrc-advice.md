---
'@santi020k/pawl': patch
---

`pawl init` and `pawl migrate` now send a legacy `.eslintrc` through `npx @eslint/migrate-config` before `pawl migrate`, which reads flat config only; they used to suggest running `pawl migrate` on the `.eslintrc` itself, or installing ESLint 9, and migration then refused it. The "Left out" note for scoped parsers and globals names policy keys that exist, `detect` and an override's `globals`, in place of `technologies`.
