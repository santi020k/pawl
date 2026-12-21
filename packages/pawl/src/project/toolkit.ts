/**
 * The ESLint toolkit: @santi020k/pawl-eslint, a package that depends on ESLint, typescript-eslint and
 * the plugins of the packs, so a project does not install each of them. A policy package can depend
 * on it, as @santi020k/pawl-policy does: then the project names only the policy, and pawl finds the
 * toolkit through it. The project's own copy of a package always wins over the toolkit's.
 */

import { existsSync, realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { ancestors } from '../utils/fs.ts'
import { readJson } from '../utils/json.ts'

export const TOOLKIT_PACKAGE = '@santi020k/pawl-eslint'

/**
 * What the toolkit brings: ESLint, typescript-eslint, the plugins of the rules in the catalog that
 * need one, and the plugins of the packs for the stacks @santi020k/eslint-config-basic covered. A
 * test holds this list to the toolkit's package.json. Plugins that are large or only fit a few
 * projects (MDX, Markdown, GraphQL, CSpell, Stencil, Storybook, NestJS, jsx-a11y and more) are not
 * in it: a project installs those itself.
 */
export const TOOLKIT_BRINGS: readonly string[] = [
  '@angular-eslint/eslint-plugin',
  '@eslint-react/eslint-plugin',
  '@eslint/js',
  '@html-eslint/eslint-plugin',
  '@next/eslint-plugin-next',
  '@tanstack/eslint-plugin-query',
  '@tanstack/eslint-plugin-router',
  '@vitest/eslint-plugin',
  'eslint',
  'eslint-plugin-astro',
  'eslint-plugin-better-tailwindcss',
  'eslint-plugin-cypress',
  'eslint-plugin-depend',
  'eslint-plugin-hono',
  'eslint-plugin-import-x',
  'eslint-plugin-jest',
  'eslint-plugin-jest-dom',
  'eslint-plugin-jsdoc',
  'eslint-plugin-jsonc',
  'eslint-plugin-lit',
  'eslint-plugin-n',
  'eslint-plugin-no-only-tests',
  'eslint-plugin-package-json',
  'eslint-plugin-perfectionist',
  'eslint-plugin-playwright',
  'eslint-plugin-pnpm',
  'eslint-plugin-promise',
  'eslint-plugin-react-hooks',
  'eslint-plugin-react-refresh',
  'eslint-plugin-regexp',
  'eslint-plugin-security',
  'eslint-plugin-solid',
  'eslint-plugin-sonarjs',
  'eslint-plugin-svelte',
  'eslint-plugin-testing-library',
  'eslint-plugin-toml',
  'eslint-plugin-unicorn',
  'eslint-plugin-unused-imports',
  'eslint-plugin-vue',
  'eslint-plugin-yml',
  'eslint-plugin-zod',
  'typescript',
  'typescript-eslint',
  'vue-eslint-parser'
]

interface Manifest {
  dependencies?: Record<string, string>
  devDependencies?: Record<string, string>
}

/** The real folder of a package as Node would find it from `from`, without reading its exports. */
const packageDir = (name: string, from: string): string | undefined => {
  for (const dir of ancestors(from)) {
    const manifest = join(dir, 'node_modules', name, 'package.json')

    if (existsSync(manifest)) return realpathSync(dirname(manifest))
  }

  return undefined
}

// Only what was found is kept: a project may install the toolkit while pawl runs, as init does.
const found = new Map<string, string>()

/**
 * The folder of the ESLint toolkit for a project: installed in the project itself, or brought by
 * one of its direct dependencies, such as its policy package. Undefined when it has none.
 */
export const toolkitDir = (root: string): string | undefined => {
  const known = found.get(root)

  if (known) return known

  let dir = packageDir(TOOLKIT_PACKAGE, root)

  if (!dir) {
    const manifest = readJson<Manifest>(join(root, 'package.json'))
    const names = Object.keys({ ...manifest?.dependencies, ...manifest?.devDependencies })

    for (const name of names) {
      const dependency = packageDir(name, root)
      const own = dependency ? readJson<Manifest>(join(dependency, 'package.json')) : undefined

      if (dependency && own?.dependencies?.[TOOLKIT_PACKAGE] !== undefined) {
        dir = packageDir(TOOLKIT_PACKAGE, dependency)

        if (dir) break
      }
    }
  }

  if (dir) found.set(root, dir)

  return dir
}

/** The folders, besides the project, that ESLint and its plugins can come from. */
export const toolkitRoots = (root: string): string[] => {
  const dir = toolkitDir(root)

  return dir ? [dir] : []
}

/** The packages the project's toolkit brings, by name. Empty without a toolkit. */
export const toolkitPackages = (root: string): Set<string> => {
  const dir = toolkitDir(root)
  const manifest = dir ? readJson<Manifest>(join(dir, 'package.json')) : undefined

  return new Set([...(dir ? [TOOLKIT_PACKAGE] : []), ...Object.keys(manifest?.dependencies ?? {})])
}
