import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

export { default as vitest } from '@vitest/eslint-plugin'
export { createTypeScriptImportResolver } from 'eslint-import-resolver-typescript'
export { default as astro } from 'eslint-plugin-astro'
export { default as importPlugin } from 'eslint-plugin-import-x'
export { default as jsonc } from 'eslint-plugin-jsonc'
export { default as playwright } from 'eslint-plugin-playwright'
export { default as svelte } from 'eslint-plugin-svelte'
export { default as vue } from 'eslint-plugin-vue'
export { default as typescript } from 'typescript-eslint'
export const pluginRoot = import.meta.dirname
export const jsxAccessibilityPluginRoot = dirname(
  fileURLToPath(import.meta.resolve('eslint-plugin-jsx-a11y/package.json'))
)
