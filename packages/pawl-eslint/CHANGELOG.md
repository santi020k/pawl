# @santi020k/pawl-eslint

## 1.2.0

### Patch Changes

- Raises the floors of the plugins to their current releases: `typescript-eslint` 8.77, `@angular-eslint/eslint-plugin` 22.9, `eslint-plugin-vue` 10.14, `eslint-plugin-pnpm` 1.10, `eslint-plugin-jsdoc` 65.9.2, `eslint-plugin-jest` 29.18.3 and `eslint-plugin-jest-dom` 5.12.5. `eslint-plugin-solid` 0.20.1 still asks for a `parse5` with a known advisory; [Troubleshooting](https://pawl.santi020k.com/guide/troubleshooting/#an-audit-reports-parse5) has the override until the plugin moves.

## 1.1.0

### Minor Changes

- First release. ESLint, `@eslint/js`, `typescript-eslint` and the plugins of pawl's packs for the common stacks in one package, so a project does not add each plugin by hand. Pawl looks for ESLint and each plugin in the project first, then here. `@santi020k/pawl-policy` depends on it. The toolkit supplies the TypeScript 6 compiler API for its copy of `typescript-eslint`.
