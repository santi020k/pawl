---
"@santi020k/pawl": patch
---

Close gaps found moving a large monorepo to Biome.

- `pawl fix` checks with Biome that every file it changed still parses. A file a fix left unparsable is put back as it was and reported as `pawl/fix-rolled-back`; the other files keep their fixes. The standard also stops applying Biome's fix for `style/noNegationElse` (`unicorn/no-negated-condition`), which joined an unbraced `if (!a) b()` / `else c()` without semicolons into a line that does not parse. The rule is still reported.
- The standard also stops applying Biome's fix for `complexity/noUselessUndefined` (`unicorn/no-useless-undefined`): it deleted the `undefined` of `return undefined`, which TypeScript's `noImplicitReturns` then refused. The rule is still reported.
- A level or `biomeOptions` the policy gives at the top level for a rule the standard turns off in Vue, Svelte and Astro files, such as `useImportType`, no longer turns it back on there. Biome cannot see what the template uses, so it rewrote a value import the template needs into `import type`. Only an override that names those files turns such a rule on for them.
- A parse error in an Astro file whose frontmatter has a line that is `---` inside a template literal, a string or a comment now says so: Biome ends the frontmatter there. `pawl doctor` names those files. Move such text into a `.ts` module and import it.
- New `formatFile(path, content)` and `formatFiles([{ path, content }])` format text with the project's Biome config, by each file's language, for code generators. They reject with a clear message when Biome is not installed, and with the path of a file Biome cannot format.
- `biomeOptions` for a `biome:group/name` rule no longer needs a level. With none anywhere in the policy, the rule runs at Biome's own default severity, and an override can give options without `rules`.
- New `globals` option, at the top level and in overrides: a list of names, or a map to `'readonly'` or `'writable'`. Biome, Oxlint and ESLint take them.
- `pawl doctor` notes HTML files with custom elements, which Biome's HTML rules `noInteractiveElementToNoninteractiveRole`, `useSemanticElements` and `useAriaPropsSupportedByRole` read as interactive native elements, and the troubleshooting guide gives the override to turn them off for those files.

Nothing breaks: the new exports and options are additions, and a policy that gave a `biome:` rule both a level and options works as before.

Migration: run `pawl sync` to bring `biome.json`, `.oxlintrc.json` and the presets up to date. A policy can drop a `rules` entry it added only so that `biomeOptions` were accepted, and an override that turned `useImportType` off again for `**/*.astro`, and use `globals` in place of turning `no-undef` off for a host's globals.
