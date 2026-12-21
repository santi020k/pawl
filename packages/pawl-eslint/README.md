# @santi020k/pawl-eslint

The ESLint toolkit for [pawl](https://pawl.santi020k.com): ESLint, `@eslint/js`, `typescript-eslint` and the plugins of pawl's packs for the stacks most projects use, in one install. Pawl looks for ESLint and each plugin in the project first, then here, so a project does not add the plugins one by one.

```sh
npm install --save-dev @santi020k/pawl @santi020k/pawl-eslint
```

`@santi020k/pawl-policy` depends on it, so a project that extends that policy gets it without naming it. A company policy can do the same by adding it to its own `dependencies`.

The toolkit includes TypeScript 6 for the compiler API used by `typescript-eslint`. If your project uses npm, installing TypeScript 7 as `typescript` can make npm give the parser’s dependencies an incompatible compiler. Keep `typescript` on 6 for linting and install the newer compiler under a separate name to build with TypeScript 7.

```sh
npm install --save-dev typescript@6 typescript7@npm:typescript@7
node node_modules/typescript7/bin/tsc --noEmit
```

## What it brings

- **The base**: `eslint`, `@eslint/js`, `typescript-eslint`, and the plugins the standard's own rules need under ESLint: `eslint-plugin-unused-imports`, `eslint-plugin-no-only-tests`, `eslint-plugin-import-x`, `eslint-plugin-react-refresh`.
- **Rule packs**: `unicorn`, `regexp`, `node`, `promise`, `sonarjs`, `security`, `perfectionist`, `jsdoc`, `depend`.
- **Formats**: `jsonc`, `yaml`, `toml`, `html`, `package-json`, `pnpm`.
- **Tests**: `vitest`, `jest`, `jest-dom`, `testing-library`, `playwright`, `cypress`.
- **Frameworks**: `astro`, `vue` (with `vue-eslint-parser`), `svelte`, `solid`, `lit`, `angular`, `next`, `preact` (`@eslint-react`), `react-hooks`, `hono`.
- **Libraries**: `zod`, `tailwind`, `tanstack-query`, `tanstack-router`.

Packs whose plugins are large or fit few projects are not in it: `markdown`, `mdx`, `graphql`, `cspell`, `stencil`, `storybook`, `nest`, `swagger`, `jsx-a11y`, `compat`, `i18next`, `ai` and `astro-doctor`. Install those plugins in the project to use their packs.

The toolkit shares its version with `@santi020k/pawl`. See [The ESLint toolkit](https://pawl.santi020k.com/guide/install/#the-eslint-toolkit).

## License

MIT
