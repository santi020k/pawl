---
"@santi020k/pawl": patch
---

`pawl migrate` asks for a supported version of a plugin the old shared config brought too old, such as `eslint-plugin-n` 16, which npm would keep. Under npm it installs the plugins after pawl, so a plugin that npm refuses, as `@vitest/eslint-plugin` is next to TypeScript 5, no longer keeps pawl from being installed.
