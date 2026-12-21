import { spawnSync } from 'node:child_process'
import { mkdirSync, rmSync, symlinkSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { check } from '../src/check/check.ts'
import { eslint as eslintEngine } from '../src/engines/eslint/engine.ts'
import { isUntypedToolConfig } from '../src/engines/eslint/plan.ts'
import { loadProject } from '../src/policy/project.ts'
import { listFiles, policyListing } from '../src/project/files.ts'
import { ignoreMatcher, makeIgnore } from '../src/project/ignores.ts'
import { TOOLKIT_PACKAGE } from '../src/project/toolkit.ts'
import {
  IMPORT_SCAN_BYTES,
  IMPORT_SCAN_FILES,
  importedBy,
  narrowWorkspaceTypes,
  type UnbuiltPackage,
  unbuiltWorkspacePackages,
  WORKSPACE_SCAN_BYTES,
  WORKSPACE_SCAN_FILES,
  workspaceUnbuilt
} from '../src/project/unbuilt.ts'
import { link, linkTypescript, project, write } from './helpers.ts'

type Files = Record<string, string | object>

const PACKAGES = ['packages/core', 'packages/app']

/** Where packages/app finds @a/core, as pnpm links it. */
const LINKED = { 'packages/app/node_modules/@a/core': 'packages/core' }

/** Where packages/core finds @a/util, as pnpm links it. */
const UTIL_LINKED = { 'packages/core/node_modules/@a/util': 'packages/util' }

/**
 * A two-package workspace: the ESM package packages/app imports @a/core, which it depends on and
 * finds linked into its node_modules. The root tsconfig resolves as Node does.
 */
const pair = (files: Files, links: Record<string, string> = LINKED): string => {
  const root = project({
    'package.json': { name: 'root', private: true },
    'tsconfig.json': { compilerOptions: { strict: true, module: 'nodenext' } },
    'packages/core/src/index.ts': 'export const x = 1\n',
    'packages/app/package.json': { name: 'app', type: 'module', dependencies: { '@a/core': 'workspace:*' } },
    'packages/app/src/a.ts': "import { x } from '@a/core'\n\nexport const y = x\n",
    ...files
  })

  for (const [at, target] of Object.entries(links)) {
    mkdirSync(dirname(join(root, at)), { recursive: true })
    symlinkSync(join(root, target), join(root, at))
  }

  return root
}

const summary = (unbuilt: readonly UnbuiltPackage[]): [string, string[]][] =>
  unbuilt.map(entry => [entry.name, entry.specifiers])

/**
 * The unbuilt packages and the imports of each that fail, both ways: by pawl's own reading of
 * TypeScript's rules, as with TypeScript 7, which has no API, and then by TypeScript 6 itself.
 */
const both = (
  root: string,
  packages: readonly string[] = PACKAGES,
  limits?: { files: number; bytes: number }
): { fallback: [string, string[]][]; typescript: [string, string[]][] } => {
  const fallback = summary(unbuiltWorkspacePackages(root, packages, null, limits))

  linkTypescript(root)

  return { fallback, typescript: summary(unbuiltWorkspacePackages(root, packages, undefined, limits)) }
}

const same = (expected: [string, string[]][]) => ({ fallback: expected, typescript: expected })

/** The packages a file reaches, both ways, from the unbuilt packages of each. */
const reachedBoth = (
  root: string,
  files: readonly string[],
  packages: readonly string[] = PACKAGES
): { fallback: string[]; typescript: string[] } => {
  const names = (typescript: null | undefined): string[] =>
    importedBy(root, files, unbuiltWorkspacePackages(root, packages, typescript), packages, undefined, typescript).map(
      entry => entry.name
    )
  const fallback = names(null)

  linkTypescript(root)

  return { fallback, typescript: names(undefined) }
}

const BUILT = {
  'packages/core/dist/index.d.ts': 'export declare const x: number\n',
  'packages/core/dist/index.js': 'export const x = 1\n'
}

const TYPED_EXPORT = { '.': { types: './dist/index.d.ts', default: './dist/index.js' } }

describe('imports that are not type entry points', () => {
  const core = {
    name: '@a/core',
    type: 'module',
    exports: {
      ...TYPED_EXPORT,
      './styles.css': './styles.css',
      './data.json': './data.json',
      './package.json': './package.json'
    }
  }
  const files = {
    ...BUILT,
    'packages/core/package.json': core,
    'packages/core/styles.css': 'a {}\n',
    'packages/core/data.json': '{}\n'
  }

  it('never make a built package unbuilt', () => {
    const root = pair({
      ...files,
      'packages/app/src/a.ts': [
        "import '@a/core/styles.css'",
        "import data from '@a/core/data.json' with { type: 'json' }",
        "import { createRequire } from 'node:module'",
        "import { x } from '@a/core'",
        '',
        "export const where = createRequire(import.meta.url).resolve('@a/core/package.json')",
        'export const y = [x, data]',
        ''
      ].join('\n')
    })

    expect(both(root)).toEqual(same([]))
  })

  it('are not read when there is too much to read and every exported subpath counts', () => {
    expect(both(pair(files), PACKAGES, { files: 0, bytes: 1_000_000 })).toEqual(same([]))
  })

  it('nor do a bundler query or a folder named in a template', () => {
    const root = pair({
      'packages/core/package.json': {
        name: '@a/core',
        type: 'module',
        exports: { ...TYPED_EXPORT, './*': './dist/*.js' }
      },
      'packages/app/src/a.ts': [
        "import url from '@a/core/logo.svg?url'",
        'export const load = (name: string) => import(`@a/core/` + name)',
        "export const base = '@a/core/'",
        'export const u = url',
        ''
      ].join('\n')
    })

    expect(both(root)).toEqual(same([]))
  })

  it('reach no narrowed check, even of a package that is not built', () => {
    const root = pair({
      'packages/core/package.json': core,
      'packages/core/styles.css': 'a {}\n',
      'packages/app/src/style.ts': "import '@a/core/styles.css'\n"
    })

    expect(reachedBoth(root, ['packages/app/src/style.ts'])).toEqual({ fallback: [], typescript: [] })
  })
})

describe('a monorepo shaped like Lumen, with every package built', () => {
  const PACKAGES_HERE = ['packages/core', 'packages/astro', 'apps/docs']
  const lumen = (): string =>
    project({
      'package.json': { name: 'lumen', private: true, type: 'module' },
      'pnpm-workspace.yaml': 'packages:\n  - apps/*\n  - packages/*\n',
      'tsconfig.json': { compilerOptions: { strict: true, module: 'preserve', moduleResolution: 'bundler' } },
      'packages/core/package.json': {
        name: '@l/core',
        type: 'module',
        exports: {
          '.': { types: './dist/index.d.ts', import: './dist/index.js' },
          './styles.css': './styles/index.css',
          './layers.css': './styles/layers.css',
          './tokens.json': './dist/tokens.json',
          './package.json': './package.json'
        }
      },
      'packages/core/src/index.ts': 'export const token = 1\n',
      'packages/core/dist/index.d.ts': 'export declare const token: number\n',
      'packages/core/dist/index.js': 'export const token = 1\n',
      'packages/core/dist/tokens.json': '{}\n',
      'packages/core/styles/index.css': 'a {}\n',
      'packages/core/styles/layers.css': '@layer base;\n',
      'packages/astro/package.json': {
        name: '@l/astro',
        type: 'module',
        dependencies: { '@l/core': 'workspace:*' },
        exports: {
          '.': { types: './dist/index.d.ts', import: './dist/index.js' },
          './runtime': './src/Runtime.astro',
          './Button.astro': './src/Button.astro',
          './sprites.webp': './assets/sprites.webp',
          './styles/*': './styles/*.css'
        }
      },
      'packages/astro/src/index.ts': "export { token } from '@l/core'\nimport '@l/core/layers.css'\n",
      'packages/astro/src/Runtime.astro': '---\n---\n<script></script>\n',
      'packages/astro/src/Button.astro': "---\nimport '@l/core/styles.css'\n---\n<button />\n",
      'packages/astro/assets/sprites.webp': 'RIFF',
      'packages/astro/styles/theme.css': 'a {}\n',
      'packages/astro/dist/index.d.ts': "export { token } from '@l/core'\n",
      'packages/astro/dist/index.js': "export { token } from '@l/core'\n",
      'apps/docs/package.json': {
        name: 'docs',
        private: true,
        type: 'module',
        dependencies: { '@l/core': 'workspace:*', '@l/astro': 'workspace:*' }
      },
      'apps/docs/src/lib/token.ts': "import { token } from '@l/astro'\n\nexport const value = token\n",
      'apps/docs/src/pages/index.astro': [
        '---',
        "import Runtime from '@l/astro/runtime'",
        "import Button from '@l/astro/Button.astro'",
        "import sprites from '@l/astro/sprites.webp'",
        "import spritesUrl from '@l/astro/sprites.webp?url'",
        "import '@l/astro/styles/theme'",
        "import { token } from '@l/astro'",
        "import tokens from '@l/core/tokens.json'",
        "import pkg from '@l/core/package.json'",
        '---',
        '<Runtime /><Button />{sprites}{spritesUrl}{token}{tokens}{pkg.version}',
        ''
      ].join('\n')
    })
  const linkPackages = (root: string): void => {
    for (const [at, name] of [
      ['apps/docs', 'core'],
      ['apps/docs', 'astro'],
      ['packages/astro', 'core']
    ] as const) {
      mkdirSync(join(root, at, 'node_modules/@l'), { recursive: true })
      symlinkSync(join(root, 'packages', name), join(root, at, 'node_modules/@l', name))
    }
  }

  it('has no unbuilt package, by either reading, read whole or capped', () => {
    const root = lumen()

    linkPackages(root)

    for (const limits of [undefined, { files: 0, bytes: 1_000_000 }])
      expect(both(root, PACKAGES_HERE, limits), JSON.stringify(limits)).toEqual(same([]))
  })

  it('names only the package whose declarations are missing once one is not built', () => {
    const root = lumen()

    linkPackages(root)
    rmSync(join(root, 'packages/astro/dist/index.d.ts'))

    expect(both(root, PACKAGES_HERE)).toEqual(same([['@l/astro', ['@l/astro']]]))
  })
})

describe('a package whose JavaScript is built but its declarations are not', () => {
  it('is unbuilt when it declares types for the entry, by either reading', () => {
    const root = pair({
      'packages/core/package.json': { name: '@a/core', type: 'module', exports: TYPED_EXPORT },
      'packages/core/dist/index.js': 'export const x = 1\n'
    })

    expect(both(root)).toEqual(same([['@a/core', ['@a/core']]]))
  })

  it('is not when it declares no types, as a JavaScript-only package does not', () => {
    const root = pair({
      'packages/core/package.json': { name: '@a/core', type: 'module', exports: { '.': './index.js' } },
      'packages/core/index.js': 'export const x = 1\n'
    })

    expect(both(root)).toEqual(same([]))
  })
})

describe('a package with only main', () => {
  const manifest = { 'packages/core/package.json': { name: '@a/core', type: 'module', main: './dist/index.js' } }

  it('is unbuilt before its build, missing the declaration next to main', () => {
    const root = pair(manifest)

    expect(both(root)).toEqual(same([['@a/core', ['@a/core']]]))
    expect(unbuiltWorkspacePackages(root, PACKAGES, null)[0]?.missing).toEqual(['dist/index.d.ts'])
  })

  it('is built once its declaration is there', () => {
    expect(both(pair({ ...manifest, ...BUILT }))).toEqual(same([]))
  })
})

describe('the resolution TypeScript uses when the tsconfig sets none', () => {
  // ESM-only declarations, imported from a CommonJS package.
  const files = {
    'tsconfig.json': { compilerOptions: { strict: true } },
    'packages/core/package.json': {
      name: '@a/core',
      exports: { '.': { import: { types: './dist/index.d.ts', default: './dist/index.js' } } }
    },
    ...BUILT,
    'packages/app/package.json': { name: 'app', dependencies: { '@a/core': 'workspace:*' } }
  }

  it('is bundler resolution from TypeScript 6 on, where every import is ESM', () => {
    expect(both(pair(files))).toEqual(same([]))
  })

  it('is the old resolution without exports in TypeScript 5, by the version installed', () => {
    const root = pair({
      ...files,
      'node_modules/typescript/package.json': { name: 'typescript', version: '5.9.3' },
      'packages/core/package.json': {
        name: '@a/core',
        types: './types/index.d.ts',
        exports: { '.': { import: { types: './dist/index.d.ts' } } }
      }
    })

    expect(summary(unbuiltWorkspacePackages(root, PACKAGES, null))).toEqual([['@a/core', ['@a/core']]])
  })
})

describe('the mode of each import, not only of its file', () => {
  // Only the import condition has types: ESM finds them, CommonJS finds nothing.
  const esmOnly = {
    'packages/core/package.json': {
      name: '@a/core',
      exports: { '.': { import: { types: './dist/index.d.mts', default: './dist/index.mjs' } } }
    },
    'packages/core/dist/index.d.mts': 'export declare const x: number\n',
    'packages/core/dist/index.mjs': 'export const x = 1\n',
    'packages/app/package.json': { name: 'app', dependencies: { '@a/core': 'workspace:*' } }
  }

  it('is ESM for an import() in a CommonJS file', () => {
    const root = pair({
      ...esmOnly,
      'packages/app/src/a.ts': "export const f = async () => (await import('@a/core')).x\n"
    })

    expect(both(root)).toEqual(same([]))
  })

  it('is what a resolution-mode attribute asks for', () => {
    const root = pair({
      ...esmOnly,
      'packages/app/src/a.ts':
        "import type { x } from '@a/core' with { 'resolution-mode': 'import' }\n\nexport type Y = typeof x\n"
    })

    expect(both(root)).toEqual(same([]))
  })

  it('is CommonJS for an import that asks for require from an ESM file', () => {
    const root = pair({
      'packages/core/package.json': {
        name: '@a/core',
        exports: { '.': { import: { types: './dist/index.d.mts' }, require: { types: './dist/index.d.cts' } } }
      },
      'packages/core/dist/index.d.mts': 'export declare const x: number\n',
      'packages/app/src/a.ts':
        "import type { x } from '@a/core' with { 'resolution-mode': 'require' }\n\nexport type Y = typeof x\n"
    })

    expect(both(root)).toEqual(same([['@a/core', ['@a/core']]]))
  })
})

describe('the tsconfig that owns a file', () => {
  it('is the referenced one that includes it, under a solution tsconfig', () => {
    const root = pair({
      'packages/core/package.json': { name: '@a/core', type: 'module', exports: TYPED_EXPORT },
      'packages/app/tsconfig.json': { files: [], references: [{ path: './tsconfig.app.json' }] },
      'packages/app/tsconfig.app.json': {
        compilerOptions: {
          module: 'esnext',
          moduleResolution: 'bundler',
          paths: { '@a/core': ['../core/src/index.ts'] }
        },
        include: ['src']
      },
      'packages/app/tsconfig.node.json': { compilerOptions: { module: 'nodenext' }, include: ['vite.config.ts'] }
    })

    expect(both(root)).toEqual(same([]))

    // A file no referenced project includes is read under the solution tsconfig, without the paths.
    write(root, { 'packages/app/other/b.ts': "import { x } from '@a/core'\n\nexport const z = x\n" })

    expect(summary(unbuiltWorkspacePackages(root, PACKAGES, null))).toEqual([['@a/core', ['@a/core']]])
  })

  // The app project matches lib/task.ts with its wildcard, but TypeScript leaves its outDir out of
  // it; the tools project lists the file in `files`, inside its own outDir, and maps @a/core to source.
  const solution = (app: object): Files => ({
    'packages/core/package.json': { name: '@a/core', type: 'module', exports: TYPED_EXPORT },
    'packages/app/src/a.ts': 'export const y = 1\n',
    'packages/app/lib/task.ts': "import { x } from '@a/core'\n\nexport const z = x\n",
    'packages/app/tsconfig.json': {
      files: [],
      references: [{ path: './tsconfig.app.json' }, { path: './tsconfig.tools.json' }]
    },
    'packages/app/tsconfig.app.json': app,
    'packages/app/tsconfig.tools.json': {
      compilerOptions: { module: 'nodenext', outDir: 'lib', paths: { '@a/core': ['../core/src/index.ts'] } },
      files: ['lib/task.ts']
    }
  })

  it("leaves a referenced project's outDir out of its wildcard, but not a file another lists", () => {
    const root = pair(solution({ compilerOptions: { module: 'nodenext', outDir: 'lib' }, include: ['**/*'] }))

    expect(both(root)).toEqual(same([]))
  })

  it('leaves out declarationDir too, from an extended tsconfig', () => {
    const root = pair({
      ...solution({ extends: './tsconfig.base.json', include: ['**/*'] }),
      'packages/app/tsconfig.base.json': { compilerOptions: { module: 'nodenext', declarationDir: 'lib' } }
    })

    expect(both(root)).toEqual(same([]))
  })

  it('keeps the outDir in the wildcard once exclude is set', () => {
    const root = pair(
      solution({ compilerOptions: { module: 'nodenext', outDir: 'lib' }, include: ['**/*'], exclude: [] })
    )

    expect(both(root)).toEqual(same([['@a/core', ['@a/core']]]))
  })
})

describe('a jsconfig.json', () => {
  const core = { 'packages/core/package.json': { name: '@a/core', type: 'module', exports: TYPED_EXPORT } }
  // Maps @a/core to its source, which needs no build, as tsconfig paths do.
  const mapped = (to: string) => ({ compilerOptions: { module: 'nodenext', paths: { '@a/core': [to] } } })

  it('is the project of a folder without a tsconfig.json, whose paths need no build', () => {
    const root = pair({ ...core, 'jsconfig.json': mapped('./packages/core/src/index.ts') })

    rmSync(join(root, 'tsconfig.json'))

    expect(both(root)).toEqual(same([]))
    expect(reachedBoth(root, ['packages/app/src/a.ts'])).toEqual({ fallback: [], typescript: [] })
  })

  it('gives way to a tsconfig.json in the same folder', () => {
    const root = pair({ ...core, 'jsconfig.json': mapped('./packages/core/src/index.ts') })

    expect(both(root)).toEqual(same([['@a/core', ['@a/core']]]))
  })

  it("of a nested package comes before the root's tsconfig.json", () => {
    const root = pair({ ...core, 'packages/app/jsconfig.json': mapped('../core/src/index.ts') })

    expect(both(root)).toEqual(same([]))
  })
})

describe('a package in a project the consumer references', () => {
  const files = {
    'packages/core/package.json': { name: '@a/core', type: 'module', exports: TYPED_EXPORT },
    'packages/core/tsconfig.json': {
      compilerOptions: { composite: true, outDir: 'dist', rootDir: 'src', module: 'nodenext' },
      include: ['src']
    }
  }

  // The language service and oxlint-tsgolint both read the referenced project's source.
  it('needs no build: its source stands for the declarations', () => {
    const root = pair({
      ...files,
      'packages/app/tsconfig.json': {
        compilerOptions: { module: 'nodenext' },
        references: [{ path: '../core' }],
        include: ['src']
      }
    })

    expect(both(root)).toEqual(same([]))
  })

  it('without rootDir, from the project folder or its src', () => {
    const root = pair({
      ...files,
      'packages/core/tsconfig.json': { compilerOptions: { composite: true, outDir: 'dist' }, include: ['src'] },
      'packages/app/tsconfig.json': { compilerOptions: { module: 'nodenext' }, references: [{ path: '../core' }] }
    })

    expect(both(root)).toEqual(same([]))
  })

  it('still needs the build without the reference', () => {
    const root = pair({
      ...files,
      'packages/app/tsconfig.json': { compilerOptions: { module: 'nodenext' }, include: ['src'] }
    })

    expect(both(root)).toEqual(same([['@a/core', ['@a/core']]]))
  })
})

describe('the answer for an import', () => {
  const other = {
    'packages/other/package.json': { name: 'other', type: 'module', dependencies: { '@a/core': 'workspace:*' } },
    'packages/other/a.ts': "import { x } from '@a/core'\n\nexport const z = x\n"
  }

  it('is kept per importing package, which finds its own installed copy', () => {
    // packages/app finds a built copy of @a/core; packages/other finds the workspace's, not built.
    const root = pair(
      {
        'packages/core/package.json': { name: '@a/core', exports: TYPED_EXPORT },
        'vendor/core/package.json': { name: '@a/core', exports: TYPED_EXPORT },
        'vendor/core/dist/index.d.ts': 'export declare const x: number\n',
        ...other
      },
      { 'packages/app/node_modules/@a/core': 'vendor/core', 'packages/other/node_modules/@a/core': 'packages/core' }
    )

    expect(both(root, [...PACKAGES, 'packages/other'])).toEqual(same([['@a/core', ['@a/core']]]))
  })

  // packages/app depends on a published @a/core@^1.0.0, whose complete copy is in its node_modules;
  // the workspace's own @a/core is 2.0.0, and not built.
  const published = (copy: Files, links: Record<string, string> = {}): string =>
    pair(
      {
        'packages/core/package.json': { name: '@a/core', version: '2.0.0', type: 'module', exports: TYPED_EXPORT },
        'packages/app/package.json': { name: 'app', type: 'module', dependencies: { '@a/core': '^1.0.0' } },
        'packages/app/node_modules/@a/core/package.json': {
          name: '@a/core',
          version: '1.0.0',
          type: 'module',
          exports: TYPED_EXPORT
        },
        ...copy
      },
      links
    )
  const publishedBuild = { 'packages/app/node_modules/@a/core/dist/index.d.ts': 'export declare const x: number\n' }

  it('reads the published version an install put in the importing package, not the workspace one', () => {
    expect(both(published(publishedBuild))).toEqual(same([]))
    expect(reachedBoth(published(publishedBuild), ['packages/app/src/a.ts'])).toEqual({ fallback: [], typescript: [] })
  })

  it('is no build when that copy has no types either, as a build of the workspace one changes nothing', () => {
    expect(both(published({}))).toEqual(same([]))
    expect(reachedBoth(published({}), ['packages/app/src/a.ts'])).toEqual({ fallback: [], typescript: [] })
  })

  // The workspace @a/core exports ./feature, not built; the published 1.0.0 copy does not export it.
  const feature = (links: Record<string, string> = {}): string =>
    published(
      {
        ...publishedBuild,
        ...other,
        'packages/core/package.json': {
          name: '@a/core',
          version: '2.0.0',
          type: 'module',
          exports: { ...TYPED_EXPORT, './feature': { types: './dist/feature.d.ts', default: './dist/feature.js' } }
        },
        ...BUILT,
        'packages/app/src/a.ts': "import { f } from '@a/core/feature'\n\nexport const y = f\n",
        'packages/other/a.ts': "import { f } from '@a/core/feature'\n\nexport const z = f\n"
      },
      links
    )

  it('is no build for a subpath the installed copy does not export, though the workspace one does', () => {
    expect(both(feature())).toEqual(same([]))
    expect(reachedBoth(feature(), ['packages/app/src/a.ts'])).toEqual({ fallback: [], typescript: [] })
  })

  it('is the build of that subpath for an importer the install links to the workspace package', () => {
    const root = feature({ 'packages/other/node_modules/@a/core': 'packages/core' })

    expect(both(root, [...PACKAGES, 'packages/other'])).toEqual(same([['@a/core', ['@a/core/feature']]]))
    expect(reachedBoth(root, ['packages/other/a.ts'], [...PACKAGES, 'packages/other'])).toEqual({
      fallback: ['@a/core'],
      typescript: ['@a/core']
    })
  })

  // A paths pattern that matches every bare name, whose target for @a/core/feature is no file.
  const catchAll = { compilerOptions: { module: 'nodenext', paths: { '*': ['./src/*'] } } }

  it('is no build either when a paths pattern matches the subpath but leads to no file', () => {
    const root = feature()

    write(root, { 'packages/app/tsconfig.json': catchAll })

    expect(both(root)).toEqual(same([]))
  })

  it('is the build of that subpath through the same paths pattern, for an importer linked to the workspace', () => {
    const root = feature({ 'packages/other/node_modules/@a/core': 'packages/core' })

    write(root, { 'packages/other/tsconfig.json': catchAll })

    expect(both(root, [...PACKAGES, 'packages/other'])).toEqual(same([['@a/core', ['@a/core/feature']]]))
  })

  it('reads the workspace package for an importer the install links to it', () => {
    const root = published({ ...publishedBuild, ...other }, { 'packages/other/node_modules/@a/core': 'packages/core' })

    expect(both(root, [...PACKAGES, 'packages/other'])).toEqual(same([['@a/core', ['@a/core']]]))
  })

  it('is no build for a built package that an install has not linked yet, which TypeScript reports', () => {
    const root = pair({ 'packages/core/package.json': { name: '@a/core', exports: TYPED_EXPORT }, ...BUILT, ...other })

    linkTypescript(root)

    expect(summary(unbuiltWorkspacePackages(root, [...PACKAGES, 'packages/other']))).toEqual([])
  })
})

describe('installed packages that depend on each other in a cycle', () => {
  // a depends on b, then c; b depends on a; c depends on @a/core. a's own declaration imports
  // nothing, b's re-exports a/sub, which re-exports c, which re-exports the unbuilt @a/core.
  const installed = (name: string, dependencies: Record<string, string>, files: Files): Files => ({
    [`node_modules/${name}/package.json`]: { name, version: '1.0.0', types: './index.d.ts', dependencies },
    ...Object.fromEntries(Object.entries(files).map(([file, text]) => [`node_modules/${name}/${file}`, text]))
  })
  const root = (): string =>
    pair(
      {
        'packages/core/package.json': { name: '@a/core', type: 'module', exports: TYPED_EXPORT },
        'packages/app/package.json': { name: 'app', type: 'module', dependencies: { a: '*', b: '*' } },
        'packages/app/src/a.ts': "import 'a'\nexport * from 'b'\n",
        ...installed('a', { b: '*', c: '*' }, { 'index.d.ts': 'export {}\n', 'sub.d.ts': "export * from 'c'\n" }),
        ...installed('b', { a: '*' }, { 'index.d.ts': "export * from 'a/sub'\n" }),
        ...installed('c', { '@a/core': '*' }, { 'index.d.ts': "export * from '@a/core'\n" })
      },
      { 'node_modules/@a/core': 'packages/core' }
    )

  it('reach the workspace package from any of them, whichever the scan asks about first', () => {
    const at = root()
    const scan = (typescript: null | undefined) => {
      const whole = unbuiltWorkspacePackages(at, PACKAGES, typescript)
      const narrowed = importedBy(at, ['packages/app/src/a.ts'], whole, PACKAGES, undefined, typescript)

      return { whole: summary(whole), narrowed: narrowed.map(entry => entry.name) }
    }
    const fallback = scan(null)

    linkTypescript(at)

    const expected = { whole: [['@a/core', ['@a/core']]], narrowed: ['@a/core'] }

    expect({ fallback, typescript: scan(undefined) }).toEqual({ fallback: expected, typescript: expected })
  })
})

describe('installed packages in a dense graph of cycles', () => {
  // The ladder: wrapper depends on p1, each pi on wrapper, p(i+1) and p(i+2), the last two on
  // wrapper only. Each declaration re-exports the next package; the last re-exports `last`.
  const COUNT = 40
  const ladder = (last: string, lastDependencies: Record<string, string>): string => {
    const files: Files = {
      'packages/core/package.json': { name: '@a/core', type: 'module', exports: TYPED_EXPORT },
      'packages/app/package.json': { name: 'app', type: 'module', dependencies: { wrapper: '*' } },
      'packages/app/src/a.ts': "export * from 'wrapper'\n",
      'packages/app/src/b.ts': "export * from '@a/core'\n",
      'node_modules/wrapper/package.json': { name: 'wrapper', types: './index.d.ts', dependencies: { p1: '*' } },
      'node_modules/wrapper/index.d.ts': "export * from 'p1'\n"
    }

    for (let index = 1; index <= COUNT; index++) {
      const next = [index + 1, index + 2].filter(other => other <= COUNT).map(other => `p${other}`)
      const dependencies = Object.fromEntries(['wrapper', ...next].map(name => [name, '*']))

      files[`node_modules/p${index}/package.json`] = {
        name: `p${index}`,
        types: './index.d.ts',
        dependencies: index === COUNT ? { ...dependencies, ...lastDependencies } : dependencies
      }
      files[`node_modules/p${index}/index.d.ts`] =
        index === COUNT ? `export * from '${last}'\n` : `export * from 'p${index + 1}'\n`
    }

    return pair(files, { 'node_modules/@a/core': 'packages/core' })
  }
  const run = (root: string) => {
    const scan = (typescript: null | undefined) =>
      importedBy(
        root,
        ['packages/app/src/a.ts'],
        unbuiltWorkspacePackages(root, PACKAGES, typescript),
        PACKAGES,
        undefined,
        typescript
      ).map(entry => entry.name)
    const fallback = scan(null)

    linkTypescript(root)

    return { fallback, typescript: scan(undefined) }
  }

  it('lead nowhere when none depends on a workspace package, read once each', () => {
    expect(run(ladder('wrapper', {}))).toEqual({ fallback: [], typescript: [] })
  })

  it('lead to the workspace package the last one depends on and re-exports', () => {
    expect(run(ladder('@a/core', { '@a/core': '*' }))).toEqual({ fallback: ['@a/core'], typescript: ['@a/core'] })
  })
})

describe('an installed package whose declarations re-export a workspace package', () => {
  const wrapper = {
    name: 'wrapper',
    version: '1.0.0',
    type: 'module',
    types: './index.d.ts',
    dependencies: { '@a/core': '*' }
  }
  const files = (at: string, core: Files = {}): Files => ({
    'packages/core/package.json': { name: '@a/core', type: 'module', exports: TYPED_EXPORT },
    'packages/app/package.json': { name: 'app', type: 'module', dependencies: { wrapper: '^1.0.0' } },
    'packages/app/src/a.ts': "export * from 'wrapper'\n",
    [`${at}/package.json`]: wrapper,
    [`${at}/index.d.ts`]: "export * from './core.js'\n",
    [`${at}/core.d.ts`]: "export * from '@a/core'\n",
    ...core
  })
  // As npm installs it, in the app's node_modules beside the link to @a/core.
  const npm = (core?: Files): string => pair(files('packages/app/node_modules/wrapper', core))
  // As pnpm installs it: the app links to the store, where @a/core is linked beside it.
  const pnpm = (core?: Files): string =>
    pair(files('node_modules/.pnpm/wrapper@1.0.0/node_modules/wrapper', core), {
      'packages/app/node_modules/wrapper': 'node_modules/.pnpm/wrapper@1.0.0/node_modules/wrapper',
      'node_modules/.pnpm/wrapper@1.0.0/node_modules/@a/core': 'packages/core'
    })
  const run = (root: string) => {
    const scan = (typescript: null | undefined) => {
      const whole = unbuiltWorkspacePackages(root, PACKAGES, typescript)
      const narrowed = importedBy(root, ['packages/app/src/a.ts'], whole, PACKAGES, undefined, typescript)

      return { whole: summary(whole), narrowed: narrowed.map(entry => entry.name) }
    }
    const fallback = scan(null)

    linkTypescript(root)

    return { fallback, typescript: scan(undefined) }
  }
  const reached = { whole: [['@a/core', ['@a/core']]], narrowed: ['@a/core'] }
  const none = { whole: [], narrowed: [] }

  it.each([
    ['npm', npm],
    ['pnpm', pnpm]
  ])('reach it through them, as %s installs them', (_, install) => {
    expect(run(install())).toEqual({ fallback: reached, typescript: reached })
  })

  it.each([
    ['npm', npm],
    ['pnpm', pnpm]
  ])('need nothing once it is built, as %s installs them', (_, install) => {
    expect(run(install(BUILT))).toEqual({ fallback: none, typescript: none })
  })

  it('do not block a narrowed check at an import of theirs pawl cannot place, as a peer left to the app', () => {
    const root = npm({
      'packages/app/node_modules/wrapper/core.d.ts': "export * from 'missing-peer'\n",
      'packages/app/src/b.ts': "export * from '@a/core'\n"
    })
    const whole = { whole: [['@a/core', ['@a/core']]], narrowed: [] }

    expect(run(root)).toEqual({ fallback: whole, typescript: whole })
  })
})

describe('bare specifiers pawl places without TypeScript', () => {
  const PACKAGES_HERE = ['packages/core', 'packages/app']
  const root = (entry: string, files: Files = {}): string =>
    pair(
      {
        'packages/core/package.json': { name: '@a/core', type: 'module', exports: TYPED_EXPORT },
        'packages/app/package.json': {
          name: 'app',
          type: 'module',
          dependencies: { '@a/core': 'workspace:*' },
          imports: { '#internal/*': './src/internal/*.ts' }
        },
        'packages/app/src/internal/core.ts': "import { x } from '@a/core'\n\nexport const y = x\n",
        'packages/app/src/entry.ts': entry,
        ...files
      },
      {}
    )
  const reached = (entry: string, files?: Files): string[] => {
    const at = root(entry, files)

    return importedBy(
      at,
      ['packages/app/src/entry.ts'],
      unbuiltWorkspacePackages(at, PACKAGES_HERE, null),
      PACKAGES_HERE,
      undefined,
      null
    ).map(entry => entry.name)
  }

  it.each([
    "import { getCollection } from 'astro:content'",
    "import { registerSW } from 'virtual:pwa-register'",
    "import { page } from '$app/stores'",
    "import Home from '~icons/mdi/home'"
  ])('do not block for a module a tool provides: %s', entry => {
    expect(reached(`${entry}\n`)).toEqual([])
  })

  it('follow a # subpath import through package.json imports', () => {
    expect(reached("import { y } from '#internal/core'\n")).toEqual(['@a/core'])
    expect(reached("import { y } from '#internal/missing'\n")).toEqual([])
  })

  it('do not block for a package Node finds outside the workspace', () => {
    const entry = "import pad from 'left-pad'\n"

    expect(reached(entry, { 'node_modules/left-pad/package.json': { name: 'left-pad' } })).toEqual([])
    expect(reached(entry)).toEqual(['@a/core'])
  })
})

describe('the packages a built package reaches', () => {
  it('are its runtime dependencies, not its devDependencies', () => {
    const packages = ['packages/core', 'packages/app', 'packages/kit', 'packages/test-utils']
    const root = pair({
      'packages/core/package.json': { name: '@a/core', exports: TYPED_EXPORT },
      ...BUILT,
      'packages/kit/package.json': {
        name: '@a/kit',
        exports: { '.': { types: './dist/index.d.ts' } },
        dependencies: { '@a/core': 'workspace:*' },
        devDependencies: { '@a/test-utils': 'workspace:*' }
      },
      'packages/kit/dist/index.d.ts': 'export declare const kit: number\n',
      'packages/kit/src/index.ts': "export { x as kit } from '@a/core'\n",
      'packages/kit/src/index.test.ts': "import { helper } from '@a/test-utils'\n\nexport const h = helper\n",
      'packages/test-utils/package.json': { name: '@a/test-utils', exports: TYPED_EXPORT },
      'packages/app/src/uses-kit.ts': "import { kit } from '@a/kit'\n\nexport const k = kit\n"
    })

    expect(summary(unbuiltWorkspacePackages(root, packages, null))).toEqual([['@a/test-utils', ['@a/test-utils']]])
    expect(
      importedBy(
        root,
        ['packages/app/src/uses-kit.ts'],
        unbuiltWorkspacePackages(root, packages, null),
        packages,
        undefined,
        null
      )
    ).toEqual([])
  })
})

describe('imports the scan used to miss', () => {
  const core = { 'packages/core/package.json': { name: '@a/core', type: 'module', exports: TYPED_EXPORT } }

  it('a /// <reference types> directive', () => {
    const root = pair({
      ...core,
      'packages/app/src/a.ts': '/// <reference types="@a/core" />\nexport const y = 1\n'
    })

    expect(both(root)).toEqual(same([['@a/core', ['@a/core']]]))
    expect(reachedBoth(root, ['packages/app/src/a.ts'])).toEqual({ fallback: ['@a/core'], typescript: ['@a/core'] })
  })

  it("a package's import of an unbuilt subpath of itself", () => {
    const root = pair({
      'packages/core/package.json': {
        name: '@a/core',
        type: 'module',
        exports: { ...TYPED_EXPORT, './extra': { types: './dist/extra.d.ts' } }
      },
      ...BUILT,
      'packages/core/src/use.ts': "import { extra } from '@a/core/extra'\n\nexport const e = extra\n"
    })

    expect(both(root)).toEqual(same([['@a/core', ['@a/core/extra']]]))
  })

  it('an import a package does not declare, of a package hoisted to the root', () => {
    const root = pair(
      { ...core, 'packages/app/package.json': { name: 'app', type: 'module' } },
      { 'node_modules/@a/core': 'packages/core' }
    )

    expect(both(root)).toEqual(same([['@a/core', ['@a/core']]]))
  })

  it('a root script that reaches a package only through tsconfig paths', () => {
    const root = pair(
      {
        ...core,
        'tsconfig.json': {
          compilerOptions: {
            strict: true,
            module: 'nodenext',
            paths: { '@a/core': ['./packages/core/dist/index.d.ts'] }
          }
        },
        'scripts/build.ts': "import { x } from '@a/core'\n\nexport const y = x\n"
      },
      {}
    )

    expect(summary(unbuiltWorkspacePackages(root, PACKAGES, null))).toEqual([['@a/core', ['@a/core']]])
    expect(
      importedBy(
        root,
        ['scripts/build.ts'],
        unbuiltWorkspacePackages(root, PACKAGES, null),
        PACKAGES,
        undefined,
        null
      ).map(entry => entry.name)
    ).toEqual(['@a/core'])
  })

  it('but not one of a package Node cannot find, which a build does not fix, in a narrowed check too', () => {
    const root = pair({ ...core, 'packages/app/package.json': { name: 'app', type: 'module' } }, {})
    const scoped = importedBy(
      root,
      ['packages/app/src/a.ts'],
      [{ name: '@a/core', dir: 'packages/core', missing: ['dist/index.d.ts'], specifiers: ['@a/core'] }],
      PACKAGES,
      undefined,
      null
    )

    expect(scoped).toEqual([])
    expect(both(root)).toEqual(same([]))
  })
})

describe('an import of a subpath the package does not export', () => {
  // Every declaration is missing, so a build would fix any subpath the package does export.
  const exports = {
    ...TYPED_EXPORT,
    './public/*': { types: './dist/public/*.d.ts', default: './dist/public/*.js' },
    './public/secret': null,
    './gone': null,
    './cjs-only': { import: null, require: { types: './dist/cjs.d.ts', default: './dist/cjs.js' } }
  }
  const scan = (files: Files) =>
    both(pair({ 'packages/core/package.json': { name: '@a/core', type: 'module', exports }, ...files }))
  const importing = (specifier: string, at = 'packages/app/src/a.ts'): Files => ({
    [at]: `import { x } from '${specifier}'\n\nexport const y = x\n`
  })

  it.each(['@a/core/private', '@a/core/gone', '@a/core/public/secret', '@a/core/cjs-only'])(
    'needs no build when nothing exports it to the import: %s',
    specifier => {
      expect(scan(importing(specifier))).toEqual(same([]))
    }
  )

  it.each(['@a/core', '@a/core/public/a'])('needs the build of a subpath it does export: %s', specifier => {
    expect(scan(importing(specifier))).toEqual(same([['@a/core', [specifier]]]))
  })

  it('needs the build of a subpath exported to require, for a require', () => {
    const files = {
      'packages/app/src/a.cts': "import core = require('@a/core/cjs-only')\n\nexport const y = core\n",
      'packages/app/src/a.ts': 'export const y = 1\n'
    }

    expect(scan(files)).toEqual(same([['@a/core', ['@a/core/cjs-only']]]))
  })

  it("follows the same rule for the package's import of itself", () => {
    const self = (specifier: string): Files => ({
      'packages/app/src/a.ts': 'export const y = 1\n',
      ...importing(specifier, 'packages/core/src/self.ts')
    })

    expect(scan(self('@a/core/private'))).toEqual(same([]))
    expect(scan(self('@a/core'))).toEqual(same([['@a/core', ['@a/core']]]))
  })

  it('reads a package without exports by path, where a missing declaration can still be the build', () => {
    const root = pair({
      'packages/core/package.json': { name: '@a/core', type: 'module', types: './dist/index.d.ts' },
      ...importing('@a/core/private')
    })

    expect(both(root)).toEqual(same([['@a/core', ['@a/core/private']]]))
  })
})

describe('a types@ condition in exports', () => {
  it('applies only to the TypeScript versions its range names', () => {
    const root = pair({
      'packages/core/package.json': {
        name: '@a/core',
        type: 'module',
        exports: {
          '.': { 'types@<5.0': './legacy/index.d.ts', types: './dist/index.d.ts', default: './dist/index.js' }
        }
      },
      ...BUILT
    })

    expect(both(root)).toEqual(same([]))
  })
})

describe('the limits of the whole-repo scan', () => {
  // Built for what is imported; an exported subpath nothing imports is not built.
  const files = {
    'packages/core/package.json': {
      name: '@a/core',
      type: 'module',
      exports: { ...TYPED_EXPORT, './extra': { types: './dist/extra.d.ts' } }
    },
    ...BUILT
  }
  const capped = [['@a/core', ['@a/core/extra']]]

  it('are larger than those of a narrowed check', () => {
    expect([WORKSPACE_SCAN_FILES, WORKSPACE_SCAN_BYTES]).toEqual([20_000, 200 * 1024 * 1024])
    expect([IMPORT_SCAN_FILES, IMPORT_SCAN_BYTES]).toEqual([2000, 20 * 1024 * 1024])
  })

  it('read every import below them, and every exported subpath past them', () => {
    const root = pair(files)
    const at = (limits?: { files: number; bytes: number }): [string, string[]][] =>
      summary(unbuiltWorkspacePackages(root, PACKAGES, null, limits))

    expect(at()).toEqual([])
    expect(at({ files: WORKSPACE_SCAN_FILES, bytes: WORKSPACE_SCAN_BYTES })).toEqual([])
    expect(at({ files: 1, bytes: WORKSPACE_SCAN_BYTES })).toEqual(capped)
    expect(at({ files: WORKSPACE_SCAN_FILES, bytes: 10 })).toEqual(capped)
  })

  it('apply to the check, which reads its workspace whole below them', async () => {
    const root = pair({ ...files, 'pnpm-workspace.yaml': 'packages:\n  - packages/*\n' })

    expect(workspaceUnbuilt(root, (await loadProject(root)).detection.workspace, 'ESLint')).toEqual([])
  })
})

describe('a check of part of a workspace', () => {
  /** Track every file in git, as a narrowed check lists the files git sees. */
  const commitAll = (root: string): void => {
    for (const args of [
      ['init', '-q', '-b', 'main'],
      ['add', '-A']
    ]) {
      const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' })

      expect(result.status, result.stderr).toBe(0)
    }
  }
  const workspace = (engine: string): string =>
    pair(
      {
        'package.json': { name: 'root', private: true, type: 'module' },
        'pnpm-workspace.yaml': 'packages:\n  - packages/*\n',
        'pawl.config.json': { engine, formatter: 'biome' },
        'packages/core/package.json': { name: '@a/core', type: 'module', exports: TYPED_EXPORT },
        'packages/app/src/plain.ts': 'export const plain = 1\n'
      },
      {}
    )

  it('keeps Oxlint from running while its own config is missing, though no checked file reaches an unbuilt package', async () => {
    const root = workspace('oxlint')

    link(root, { tsgolint: true })
    commitAll(root)

    const result = await check({ root, files: ['packages/app/src/plain.ts'] })

    expect(result.setup.map(issue => issue.code)).toContain('oxlint-config-missing')
    expect(result.setup.map(issue => issue.code)).not.toContain('workspace-unbuilt')
    expect(result.commands.some(command => command.startsWith('oxlint'))).toBe(false)
  }, 60_000)

  it('loads no TypeScript to narrow the scope, only once a type-aware engine asks', () => {
    // A stand-in for the project's TypeScript that counts how often the process loads it.
    const key = `pawlTypescriptLoads${Date.now()}`
    const root = pair({
      'packages/core/package.json': { name: '@a/core', type: 'module', exports: TYPED_EXPORT },
      'node_modules/typescript/package.json': { name: 'typescript', version: '6.0.3', main: './index.js' },
      'node_modules/typescript/index.js': `globalThis.${key} = (globalThis.${key} ?? 0) + 1\nmodule.exports = {}\n`
    })
    const detected = { packages: PACKAGES }
    const loads = (): unknown => Reflect.get(globalThis, key)

    narrowWorkspaceTypes(root, detected, ['packages/app/src/a.ts'])

    expect(loads()).toBeUndefined()
    expect(summary(workspaceUnbuilt(root, detected, 'ESLint'))).toEqual([['@a/core', ['@a/core']]])
    expect(loads()).toBe(1)
  })

  it('reads the workspace once, for every engine and the scope', async () => {
    const root = workspace('eslint')
    const { detection } = await loadProject(root)
    const whole = workspaceUnbuilt(root, detection.workspace, 'ESLint')

    expect(summary(whole)).toEqual([['@a/core', ['@a/core']]])
    expect(workspaceUnbuilt(root, detection.workspace, 'ESLint')).toBe(whole)

    // Narrowed to a file that reaches nothing, without the whole-repo scan's answer.
    narrowWorkspaceTypes(root, detection.workspace, ['packages/app/src/plain.ts'])

    const narrowed = workspaceUnbuilt(root, detection.workspace, 'ESLint')

    expect(narrowed).toEqual([])
    expect(workspaceUnbuilt(root, detection.workspace, 'ESLint')).toBe(narrowed)

    narrowWorkspaceTypes(root, detection.workspace, ['packages/app/src/a.ts'])

    expect(summary(workspaceUnbuilt(root, detection.workspace, 'ESLint'))).toEqual([['@a/core', ['@a/core']]])

    // Another detection of the same root reads it again.
    write(root, BUILT)

    expect(workspaceUnbuilt(root, (await loadProject(root)).detection.workspace, 'ESLint')).toEqual([])
  })
})

describe('a method named import, require or from', () => {
  const core = { 'packages/core/package.json': { name: '@a/core', type: 'module', exports: TYPED_EXPORT } }
  const scan = (source: string) => {
    const root = pair({ ...core, 'packages/app/src/a.ts': source })

    return { whole: both(root), narrowed: reachedBoth(root, ['packages/app/src/a.ts']) }
  }
  const none = { whole: same([]), narrowed: { fallback: [], typescript: [] } }
  const reached = {
    whole: same([['@a/core', ['@a/core']]]),
    narrowed: { fallback: ['@a/core'], typescript: ['@a/core'] }
  }

  it.each([
    ["const registry = { import(name: string) { return name } }\nexport const r = registry.import('@a/core')\n"],
    [
      "declare const registry: { import(name: string): string } | undefined\nexport const r = registry?.import('@a/core')\n"
    ],
    ["declare const mock: { require(name: string): unknown }\nexport const r = mock. /* c */ require('@a/core')\n"],
    ["export const letters = Array.from('@a/core')\n"]
  ])('imports no module: %s', source => {
    expect(scan(source)).toEqual(none)
  })

  it.each([
    ["export const load = () => import('@a/core')\n"],
    ["import core = require('@a/core')\n\nexport const y = core\n"]
  ])('leaves a real import() or require() an import: %s', source => {
    expect(scan(source)).toEqual(reached)
  })
})

describe('comments and template literals', () => {
  const unbuiltCore = { 'packages/core/package.json': { name: '@a/core', type: 'module', exports: TYPED_EXPORT } }

  it('are no imports, so a word in backticks in a comment blocks nothing', () => {
    const root = pair({
      ...unbuiltCore,
      'packages/app/src/count.ts': [
        '/** Counts up from `min` to `max`, as `import(`x`)` would not. */',
        "// import { x } from '@a/core'",
        "/* export * from '@a/core' */",
        "const note = `import { x } from '@a/core'`",
        'export const count = (min: number) => min + note.length',
        ''
      ].join('\n')
    })

    expect(
      importedBy(
        root,
        ['packages/app/src/count.ts'],
        unbuiltWorkspacePackages(root, PACKAGES, null),
        PACKAGES,
        undefined,
        null
      )
    ).toEqual([])
    expect(summary(unbuiltWorkspacePackages(root, PACKAGES, null))).toEqual([['@a/core', ['@a/core']]])
  })

  it('count only as what import() or require() takes, without a placeholder', () => {
    const root = pair({
      ...unbuiltCore,
      'packages/app/src/a.ts': `export const load = () => import(\`@a/core\`)\nexport const pick = (name: string) => import(\`@a/core/\${name}\`)\n`
    })

    expect(both(root)).toEqual(same([['@a/core', ['@a/core']]]))
  })

  it('keep the interpolated expressions of a template as code, where an import() still counts', () => {
    const root = pair({
      ...unbuiltCore,
      'packages/app/src/a.ts': `export const value = async () => \`\${(await import('@a/core')).x}\`\n`
    })

    expect(both(root)).toEqual(same([['@a/core', ['@a/core']]]))
    expect(reachedBoth(root, ['packages/app/src/a.ts'])).toEqual({ fallback: ['@a/core'], typescript: ['@a/core'] })
  })
})

describe('the targets of an exports entry', () => {
  it('are tried in turn: a condition after a missing types target', () => {
    const root = pair({
      'tsconfig.json': { compilerOptions: { strict: true, module: 'nodenext', customConditions: ['source'] } },
      'packages/core/package.json': {
        name: '@a/core',
        type: 'module',
        exports: { '.': { types: './dist/index.d.ts', source: './src/index.ts' } }
      }
    })

    expect(both(root)).toEqual(same([]))
  })

  it('are tried in turn: the entries of an array', () => {
    const root = pair({
      'packages/core/package.json': {
        name: '@a/core',
        type: 'module',
        exports: { '.': ['./dist/index.d.ts', './src/index.ts'] }
      }
    })

    expect(both(root)).toEqual(same([]))
  })

  it('are none for exports: null, which is no exports field', () => {
    const root = pair({
      'packages/core/package.json': { name: '@a/core', type: 'module', exports: null, types: './dist/index.d.ts' },
      ...BUILT
    })

    expect(both(root)).toEqual(same([]))
  })

  it('are none for a subpath exported as null, which no build fixes', () => {
    const root = pair({
      'packages/core/package.json': {
        name: '@a/core',
        type: 'module',
        exports: { ...TYPED_EXPORT, './internal': null }
      },
      ...BUILT,
      'packages/app/src/a.ts':
        "import { x } from '@a/core'\nimport { y } from '@a/core/internal'\n\nexport const z = [x, y]\n"
    })

    expect(both(root)).toEqual(same([]))
  })

  it('skip a types@ key whose range has a part TypeScript cannot read', () => {
    const root = pair({
      'packages/core/package.json': {
        name: '@a/core',
        type: 'module',
        exports: {
          '.': {
            'types@>=4.0 || not-a-range': './legacy/index.d.ts',
            types: './dist/index.d.ts',
            default: './dist/index.js'
          }
        }
      },
      ...BUILT
    })

    expect(both(root)).toEqual(same([]))
  })
})

describe('typesVersions', () => {
  const mappedRoot = {
    'packages/core/package.json': {
      name: '@a/core',
      type: 'module',
      types: 'index.d.ts',
      typesVersions: { '*': { '*': ['generated/*'] } }
    },
    'packages/core/index.d.ts': 'export declare const x: number\n'
  }

  // A CommonJS consumer, as TypeScript reads one under Node resolution.
  const commonjs = { 'packages/app/package.json': { name: 'app', dependencies: { '@a/core': 'workspace:*' } } }

  it('map the types entry of the package itself, so the file it names alone is not enough', () => {
    expect(both(pair({ ...mappedRoot, ...commonjs }))).toEqual(same([['@a/core', ['@a/core']]]))
    expect(
      both(
        pair({
          ...mappedRoot,
          'tsconfig.json': { compilerOptions: { strict: true, module: 'preserve', moduleResolution: 'bundler' } }
        })
      )
    ).toEqual(same([['@a/core', ['@a/core']]]))
  })

  it('leave an ESM import under Node resolution its fallback to the index, as TypeScript 6 does', () => {
    expect(both(pair(mappedRoot))).toEqual(same([]))
  })

  it('find the package built once the file they map it to is there', () => {
    expect(
      both(pair({ ...mappedRoot, 'packages/core/generated/index.d.ts': 'export declare const x: number\n' }))
    ).toEqual(same([]))
  })

  it('map a subpath of a package without exports to the declarations its build writes', () => {
    const root = pair({
      'tsconfig.json': { compilerOptions: { strict: true, module: 'commonjs', moduleResolution: 'node10' } },
      'packages/core/package.json': {
        name: '@a/core',
        main: './dist/index.js',
        types: './dist/index.d.ts',
        typesVersions: { '*': { '*': ['dist/*'] } }
      },
      ...BUILT,
      'packages/app/package.json': { name: 'app', dependencies: { '@a/core': 'workspace:*' } },
      'packages/app/src/a.ts': "import { u } from '@a/core/utils'\n\nexport const v = u\n"
    })

    expect(both(root)).toEqual(same([['@a/core', ['@a/core/utils']]]))
  })
})

describe('the files whose imports count', () => {
  const unbuiltCore = { 'packages/core/package.json': { name: '@a/core', type: 'module', exports: TYPED_EXPORT } }
  const files = {
    ...unbuiltCore,
    'packages/app/src/a.ts': 'export const y = 1\n',
    'packages/app/scripts/gen.mjs': "import { x } from '@a/core'\n\nconsole.log(x)\n",
    'packages/app/src/Page.astro': "---\nimport { x } from '@a/core'\n---\n<p>{x}</p>\n"
  }
  const forEngine = (root: string, engine: 'ESLint' | 'Oxlint'): [string, string[]][] =>
    summary(unbuiltWorkspacePackages(root, PACKAGES, null, undefined, { engine }))

  it('are the TypeScript files for ESLint, and the JavaScript too for Oxlint, never components', () => {
    const root = pair(files)

    expect(forEngine(root, 'ESLint')).toEqual([])
    expect(forEngine(root, 'Oxlint')).toEqual([['@a/core', ['@a/core']]])

    write(root, { 'packages/app/scripts/gen.mjs': 'console.log(1)\n' })

    expect(forEngine(root, 'Oxlint')).toEqual([])
  })

  it('include the JavaScript a TypeScript file imports by a relative path', () => {
    const root = pair({
      ...files,
      'packages/app/src/a.ts': "export { x } from '../scripts/gen.mjs'\n"
    })

    expect(forEngine(root, 'ESLint')).toEqual([['@a/core', ['@a/core']]])
  })

  it('start a narrowed check only from the files the engine lints', () => {
    const root = pair(files)
    const unbuilt = unbuiltWorkspacePackages(root, PACKAGES, null, undefined, { engine: 'Oxlint' })
    const reached = (engine: 'ESLint' | 'Oxlint'): string[] =>
      importedBy(
        root,
        ['packages/app/scripts/gen.mjs', 'packages/app/src/Page.astro'],
        unbuilt,
        PACKAGES,
        undefined,
        null,
        { engine }
      ).map(entry => entry.name)

    expect(reached('ESLint')).toEqual([])
    expect(reached('Oxlint')).toEqual(['@a/core'])
  })
})

describe('a require of a workspace package', () => {
  // Only the require condition's declarations are built.
  const files = (tsconfig: object, source: string): Files => ({
    'tsconfig.json': { compilerOptions: { strict: true, ...tsconfig } },
    'packages/core/package.json': {
      name: '@a/core',
      exports: { '.': { import: { types: './dist/index.d.mts' }, require: { types: './dist/index.d.cts' } } }
    },
    'packages/core/dist/index.d.cts': 'export declare const x: number\n',
    'packages/app/src/a.ts': source
  })
  const preserve = { module: 'preserve', moduleResolution: 'bundler' }

  it('matches require under bundler resolution, as import x = require() does', () => {
    expect(both(pair(files(preserve, "import core = require('@a/core')\n\nexport const y = core.x\n")))).toEqual(
      same([])
    )
  })

  it('matches require for a require() call too, by pawl reading it', () => {
    expect(
      summary(
        unbuiltWorkspacePackages(
          pair(files(preserve, "const core = require('@a/core')\n\nexport const y = core.x\n")),
          PACKAGES,
          null
        )
      )
    ).toEqual([])
  })

  it('while an import there matches import, unless module is commonjs', () => {
    const source = "import { x } from '@a/core'\n\nexport const y = x\n"

    expect(both(pair(files(preserve, source)))).toEqual(same([['@a/core', ['@a/core']]]))
    expect(both(pair(files({ module: 'commonjs', moduleResolution: 'bundler' }, source)))).toEqual(same([]))
  })
})

describe('files the engines ignore', () => {
  const files = {
    'packages/core/package.json': { name: '@a/core', type: 'module', exports: TYPED_EXPORT },
    'packages/app/src/a.ts': 'export const y = 1\n',
    'packages/app/fixtures/example.ts': "import { x } from '@a/core'\n\nexport const z = x\n"
  }
  const ignored = makeIgnore(['**/fixtures/**'])

  it('are no place a scan starts from, whole or narrowed', () => {
    const root = pair(files)
    const unbuilt = unbuiltWorkspacePackages(root, PACKAGES, null)

    expect(summary(unbuilt)).toEqual([['@a/core', ['@a/core']]])
    expect(summary(unbuiltWorkspacePackages(root, PACKAGES, null, undefined, { ignored }))).toEqual([])
    expect(
      importedBy(root, ['packages/app/fixtures/example.ts'], unbuilt, PACKAGES, undefined, null, { ignored })
    ).toEqual([])
  })

  it('are still read when a checked file imports one, as its types are', () => {
    const root = pair({ ...files, 'packages/app/src/a.ts': "export { z } from '../fixtures/example.ts'\n" })

    expect(summary(unbuiltWorkspacePackages(root, PACKAGES, null, undefined, { ignored }))).toEqual([
      ['@a/core', ['@a/core']]
    ])
  })

  it("follow the policy's ignore for ESLint", async () => {
    const root = pair(
      {
        ...files,
        'package.json': { name: 'root', private: true, type: 'module' },
        'pnpm-workspace.yaml': 'packages:\n  - packages/*\n',
        'pawl.config.json': { engine: 'eslint', formatter: 'biome', ignore: ['**/fixtures/**'] }
      },
      {}
    )

    link(root, { eslint: true })
    linkTypescript(root)

    expect(eslintEngine.inspect(await loadProject(root)).issues).toEqual([])

    write(root, { 'pawl.config.json': { engine: 'eslint', formatter: 'biome' } })

    expect(eslintEngine.inspect(await loadProject(root)).issues.map(issue => issue.code)).toEqual(['workspace-unbuilt'])
  })
})

describe('a consumer the .gitignore lists', () => {
  // packages/app/src/ignored.ts, which git ignores, is the only file that imports the unbuilt @a/core.
  const root = (config: object): string => {
    const at = pair(
      {
        'package.json': { name: 'root', private: true, type: 'module' },
        'pnpm-workspace.yaml': 'packages:\n  - packages/*\n',
        'pawl.config.json': { engine: 'eslint', formatter: 'biome', ...config },
        '.gitignore': 'packages/app/src/ignored.ts\n',
        'packages/core/package.json': { name: '@a/core', type: 'module', exports: TYPED_EXPORT },
        'packages/app/src/a.ts': 'export const y = 1\n',
        'packages/app/src/ignored.ts': "import { x } from '@a/core'\n\nexport const z = x\n"
      },
      LINKED
    )

    for (const args of [
      ['init', '-q', '-b', 'main'],
      ['add', '-A']
    ]) {
      const result = spawnSync('git', args, { cwd: at, encoding: 'utf8' })

      expect(result.status, result.stderr).toBe(0)
    }

    return at
  }

  it('is scanned when the scan lists what git ignores, by either resolver', () => {
    const at = root({})
    const scan = (typescript: null | undefined, listing: { gitignored?: boolean }) =>
      summary(unbuiltWorkspacePackages(at, PACKAGES, typescript, undefined, { listing }))
    const fallback = [scan(null, {}), scan(null, { gitignored: true })]

    linkTypescript(at)

    const typescript = [scan(undefined, {}), scan(undefined, { gitignored: true })]
    const expected = [[], [['@a/core', ['@a/core']]]]

    expect({ fallback, typescript }).toEqual({ fallback: expected, typescript: expected })
  })

  it('stops ESLint under gitignore: false, and only then', async () => {
    const inspect = async (config: object): Promise<string[]> => {
      const at = root(config)

      link(at, { eslint: true })
      linkTypescript(at)

      return eslintEngine.inspect(await loadProject(at)).issues.map(issue => issue.code)
    }

    expect(await inspect({ gitignore: false })).toEqual(['workspace-unbuilt'])
    expect(await inspect({})).toEqual([])
  })
})

describe('a consumer a policy re-include brings back into an ignored folder', () => {
  // The policy ignores packages/app/out/**, which git ignores too, and brings back every keep.ts.
  const root = (reinclude: string): string => {
    const at = pair(
      {
        'package.json': { name: 'root', private: true, type: 'module' },
        'pnpm-workspace.yaml': 'packages:\n  - packages/*\n',
        'pawl.config.json': {
          engine: 'eslint',
          formatter: 'biome',
          gitignore: false,
          ignore: ['packages/app/out/**', reinclude]
        },
        '.gitignore': 'packages/app/out/\n',
        'packages/core/package.json': { name: '@a/core', type: 'module', exports: TYPED_EXPORT },
        'packages/app/src/a.ts': 'export const y = 1\n',
        'packages/app/out/keep.ts': "import { x } from '@a/core'\n\nexport const z = x\n"
      },
      LINKED
    )
    const result = spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: at, encoding: 'utf8' })

    expect(result.status, result.stderr).toBe(0)

    return at
  }

  it.each([
    ['at any depth', '!**/keep.ts'],
    ['by name', '!keep.ts'],
    ['by path', '!packages/app/out/keep.ts']
  ])('is listed and scanned, re-included %s, by either resolver', async (_, reinclude) => {
    const at = root(reinclude)
    const { policy, detection } = await loadProject(at)
    const listing = policyListing(at, policy, detection.ignores)
    const ignored = ignoreMatcher(at, policy, detection.ignores)
    const scan = (typescript: null | undefined) =>
      summary(unbuiltWorkspacePackages(at, PACKAGES, typescript, undefined, { ignored, listing }))

    expect(ignored('packages/app/out/keep.ts')).toBe(false)
    expect(listFiles(at, listing)).toContain('packages/app/out/keep.ts')

    const fallback = scan(null)

    linkTypescript(at)

    expect({ fallback, typescript: scan(undefined) }).toEqual(same([['@a/core', ['@a/core']]]))
  })
})

describe('the local imports the whole-repo scan follows', () => {
  const files = (helper: string): Files => ({
    'packages/core/package.json': { name: '@a/core', type: 'module', exports: TYPED_EXPORT },
    'packages/app/tsconfig.json': { compilerOptions: { strict: true, module: 'nodenext', paths: { '@/*': ['./*'] } } },
    // With the extension an ESM file under Node resolution needs.
    'packages/app/src/a.ts': `import { z } from '@/${helper}.js'\n\nexport const y = z\n`,
    [`packages/app/${helper}.ts`]: "import { x } from '@a/core'\n\nexport const z = x\n"
  })
  const ignored = makeIgnore(['**/fixtures/**'])

  it('include an ignored file a checked file imports through a tsconfig alias', () => {
    const root = pair(files('fixtures/helper'))
    const fallback = summary(unbuiltWorkspacePackages(root, PACKAGES, null, undefined, { ignored }))

    linkTypescript(root)

    expect({
      fallback,
      typescript: summary(unbuiltWorkspacePackages(root, PACKAGES, undefined, undefined, { ignored }))
    }).toEqual(same([['@a/core', ['@a/core']]]))
  })

  it('read a file an alias leads to once, when it is checked itself too', () => {
    const root = pair(files('src/helper'))
    const unbuilt = unbuiltWorkspacePackages(root, PACKAGES, null, undefined, { ignored })

    expect(summary(unbuilt)).toEqual([['@a/core', ['@a/core']]])
    expect(both(root)).toEqual(same([['@a/core', ['@a/core']]]))
  })
})

describe('the file TypeScript picks', () => {
  const unbuiltCore = { 'packages/core/package.json': { name: '@a/core', type: 'module', exports: TYPED_EXPORT } }

  it.each([
    ['./helper.js', 'helper.ts', 'helper.js'],
    ['./helper.mjs', 'helper.mts', 'helper.mjs']
  ])('for %s is %s, not %s beside it', (specifier, source, emitted) => {
    const root = pair({
      ...unbuiltCore,
      'packages/app/src/entry.ts': `export { x } from '${specifier}'\n`,
      [`packages/app/src/${source}`]: "export { x } from '@a/core'\n",
      [`packages/app/src/${emitted}`]: 'export const x = 1\n'
    })

    expect(reachedBoth(root, ['packages/app/src/entry.ts'])).toEqual({ fallback: ['@a/core'], typescript: ['@a/core'] })
  })
})

describe('a relative import without its extension', () => {
  const unbuiltCore = { 'packages/core/package.json': { name: '@a/core', type: 'module', exports: TYPED_EXPORT } }
  // packages/app is ESM under Node resolution: TypeScript completes no path an import there names.
  const reached = (entry: string, source: string, files: Files = {}) => {
    const root = pair({
      ...unbuiltCore,
      [`packages/app/src/${entry}`]: source,
      'packages/app/src/helper.ts': "export { x } from '@a/core'\n",
      'packages/app/src/helper.js': 'export const x = 1\n',
      'packages/app/src/lib/index.ts': "export { x } from '@a/core'\n",
      ...files
    })

    return reachedBoth(root, [`packages/app/src/${entry}`])
  }
  const none = { fallback: [], typescript: [] }
  const core = { fallback: ['@a/core'], typescript: ['@a/core'] }

  it.each([
    ["export { x } from './helper'\n"],
    ["export const load = () => import('./helper')\n"],
    ["export { x } from './lib'\n"]
  ])('leads nowhere from an ESM file under Node resolution: %s', source => {
    expect(reached('entry.ts', source)).toEqual(none)
  })

  it('leads to the TypeScript file from a CommonJS file, not the JavaScript beside it', () => {
    expect(reached('entry.cts', "import helper = require('./helper')\n\nexport const y = helper\n")).toEqual(core)
  })

  it('is completed under bundler resolution, a file and a folder alike', () => {
    const bundler = {
      'packages/app/tsconfig.json': { compilerOptions: { module: 'esnext', moduleResolution: 'bundler' } }
    }

    expect(reached('entry.ts', "export { x } from './helper'\n", bundler)).toEqual(core)
    expect(reached('entry.ts', "export { x } from './lib'\n", bundler)).toEqual(core)
  })
})

describe('equal prefixes of patterns', () => {
  it('in exports, the longer pattern wins, as in Node', () => {
    const root = pair({
      'packages/core/package.json': {
        name: '@a/core',
        type: 'module',
        exports: { './*': './dist/*.d.ts', './*.js': './src/*.ts' }
      },
      'packages/core/src/foo.ts': 'export const foo = 1\n',
      'packages/app/src/a.ts': "import { foo } from '@a/core/foo.js'\n\nexport const y = foo\n"
    })

    expect(both(root)).toEqual(same([]))
  })

  it('in paths, the first one wins, as in TypeScript', () => {
    const root = pair({
      'tsconfig.json': {
        compilerOptions: {
          strict: true,
          module: 'nodenext',
          baseUrl: '.',
          paths: { '@a/*': ['./nowhere/*'], '@a/*e': ['./packages/core/src/index.ts'] }
        }
      },
      'packages/core/package.json': { name: '@a/core', type: 'module', exports: TYPED_EXPORT }
    })

    expect(both(root)).toEqual(same([['@a/core', ['@a/core']]]))
  })
})

describe('a narrowed check and the whole-repo scan', () => {
  const PACKAGES_HERE = ['packages/core', 'packages/util', 'packages/app']
  const ignored = makeIgnore(['**/fixtures/**'])
  // packages/app/src/entry.ts imports the built @a/core, whose declaration reaches the unbuilt @a/util.
  const base = (core: Files): Files => ({
    'packages/util/package.json': { name: '@a/util', type: 'module', exports: TYPED_EXPORT },
    'packages/core/package.json': {
      name: '@a/core',
      type: 'module',
      exports: TYPED_EXPORT,
      dependencies: { '@a/util': 'workspace:*' }
    },
    'packages/app/src/entry.ts': "import { x } from '@a/core'\n\nexport const y = x\n",
    ...core
  })
  // As a build writes them: the declaration imports what the source does.
  const FIXTURES: Record<string, Files> = {
    'an ignored helper the declaration re-exports': base({
      'packages/core/src/index.ts': "export * from '../fixtures/helper.js'\n",
      'packages/core/dist/index.d.ts': "export * from '../fixtures/helper.js'\n",
      'packages/core/fixtures/helper.ts': "export * from '@a/util'\n"
    }),
    'an ignored helper through a # import': base({
      'packages/core/package.json': {
        name: '@a/core',
        type: 'module',
        exports: TYPED_EXPORT,
        imports: { '#lib/*': './fixtures/*' },
        dependencies: { '@a/util': 'workspace:*' }
      },
      'packages/core/src/index.ts': "export * from '#lib/helper.js'\n",
      'packages/core/dist/index.d.ts': "export * from '#lib/helper.js'\n",
      'packages/core/fixtures/helper.ts': "export * from '@a/util'\n"
    }),
    'a direct import in the declaration': base({
      'packages/core/src/index.ts': "export * from '@a/util'\n",
      'packages/core/dist/index.d.ts': "export * from '@a/util'\n"
    })
  }

  it.each(Object.keys(FIXTURES))('agree on what an import reaches: %s', name => {
    const root = pair(FIXTURES[name] ?? {}, { ...LINKED, ...UTIL_LINKED })
    const run = (typescript: null | undefined): { whole: string[]; narrowed: string[] } => {
      const whole = unbuiltWorkspacePackages(root, PACKAGES_HERE, typescript, undefined, { ignored })
      const narrowed = importedBy(root, ['packages/app/src/entry.ts'], whole, PACKAGES_HERE, undefined, typescript, {
        ignored
      })

      return { whole: whole.map(entry => entry.name), narrowed: narrowed.map(entry => entry.name) }
    }
    const fallback = run(null)

    linkTypescript(root)

    const typescript = run(undefined)

    for (const result of [fallback, typescript]) {
      expect(result.whole).toContain('@a/util')
      // Everything the whole-repo scan reports that the file reaches, it reports too.
      expect(result.narrowed).toEqual(result.whole.filter(entry => entry === '@a/util'))
    }
  })
})

describe('a narrowed check through a built package', () => {
  const PACKAGES_HERE = ['packages/core', 'packages/app', 'packages/kit', 'packages/extra']
  // packages/app/src/entry.ts imports @a/kit, which depends on the unbuilt @a/core and @a/extra.
  const kit = (files: Files, links: Record<string, string> = {}): string =>
    pair(
      {
        'packages/core/package.json': { name: '@a/core', type: 'module', exports: TYPED_EXPORT },
        'packages/extra/package.json': { name: '@a/extra', type: 'module', exports: TYPED_EXPORT },
        'packages/kit/package.json': {
          name: '@a/kit',
          type: 'module',
          exports: TYPED_EXPORT,
          dependencies: { '@a/core': 'workspace:*', '@a/extra': 'workspace:*' }
        },
        'packages/kit/src/index.ts': 'export const kit = 1\n',
        'packages/kit/src/experimental.ts': "export { x as experimental } from '@a/extra'\n",
        'packages/app/package.json': { name: 'app', type: 'module', dependencies: { '@a/kit': 'workspace:*' } },
        'packages/app/src/a.ts': 'export const y = 1\n',
        'packages/app/src/entry.ts': "import { kit } from '@a/kit'\n\nexport const k = kit\n",
        ...files
      },
      {
        'packages/app/node_modules/@a/kit': 'packages/kit',
        'packages/kit/node_modules/@a/core': 'packages/core',
        'packages/kit/node_modules/@a/extra': 'packages/extra',
        ...links
      }
    )
  const run = (root: string) => {
    const scan = (typescript: null | undefined) => {
      const whole = unbuiltWorkspacePackages(root, PACKAGES_HERE, typescript)
      const narrowed = importedBy(root, ['packages/app/src/entry.ts'], whole, PACKAGES_HERE, undefined, typescript)

      return { whole: whole.map(entry => entry.name), narrowed: narrowed.map(entry => entry.name) }
    }
    const fallback = scan(null)

    linkTypescript(root)

    return { fallback, typescript: scan(undefined) }
  }
  const expected = (whole: string[], narrowed: string[]) => ({
    fallback: { whole, narrowed },
    typescript: { whole, narrowed }
  })

  it('reads its declaration, not a source beside it the declaration does not import', () => {
    const root = kit({ 'packages/kit/dist/index.d.ts': 'export declare const kit: number\n' })

    expect(run(root)).toEqual(expected(['@a/extra'], []))
  })

  it('reaches what its declaration imports', () => {
    const root = kit({
      'packages/kit/src/index.ts': "export { x as kit } from '@a/core'\n",
      'packages/kit/dist/index.d.ts': "export { x as kit } from '@a/core'\n"
    })

    expect(run(root)).toEqual(expected(['@a/core', '@a/extra'], ['@a/core']))
  })

  it('reads the source a project reference redirects it to, and only what that source imports', () => {
    const root = kit({
      'packages/kit/src/index.ts': "export { x as kit } from '@a/core'\n",
      'packages/kit/tsconfig.json': {
        compilerOptions: { composite: true, outDir: 'dist', rootDir: 'src', module: 'nodenext' },
        include: ['src']
      },
      'packages/app/tsconfig.json': {
        compilerOptions: { module: 'nodenext' },
        references: [{ path: '../kit' }],
        include: ['src']
      }
    })

    expect(run(root)).toEqual(expected(['@a/core', '@a/extra'], ['@a/core']))
  })
})

describe('reference directives', () => {
  const unbuiltCore = { 'packages/core/package.json': { name: '@a/core', type: 'module', exports: TYPED_EXPORT } }
  const REFERENCE = '/// <reference types="@a/core" />'

  it.each([
    ['in a template literal', `const fixture = \`\n${REFERENCE}\n\`\n\nexport const y = fixture\n`, []],
    ['in a block comment', `/*\n${REFERENCE}\n*/\nexport const y = 1\n`, []],
    ['after the first statement', `export const y = 1\n${REFERENCE}\n`, []],
    [
      'at the top, after a comment',
      `#!/usr/bin/env node\n// A banner.\n${REFERENCE}\n\nexport const y = 1\n`,
      [['@a/core', ['@a/core']]]
    ]
  ])('count only in the leading comments: %s', (_, source, expected) => {
    expect(both(pair({ ...unbuiltCore, 'packages/app/src/a.ts': source }))).toEqual(
      same(expected as [string, string[]][])
    )
  })
})

describe('a tsconfig paths entry for a name the package depends on', () => {
  it('leads to the local file first, as TypeScript reads paths before node_modules', () => {
    const root = pair({
      'packages/core/package.json': { name: '@a/core', type: 'module', exports: TYPED_EXPORT },
      'packages/app/package.json': {
        name: 'app',
        type: 'module',
        dependencies: { '@a/core': 'workspace:*', lodash: '^4.0.0' }
      },
      'packages/app/tsconfig.json': {
        compilerOptions: { strict: true, module: 'nodenext', paths: { lodash: ['./src/helper.ts'] } }
      },
      'packages/app/src/entry.ts': "import { x } from 'lodash'\n\nexport const y = x\n",
      'packages/app/src/helper.ts': "export { x } from '@a/core'\n"
    })

    expect(reachedBoth(root, ['packages/app/src/entry.ts'])).toEqual({ fallback: ['@a/core'], typescript: ['@a/core'] })
  })
})

describe('a # import the package.json maps to a workspace package', () => {
  it.each([
    ['a plain target', '@a/core'],
    ['a conditional target', { import: '@a/core', default: './src/missing.ts' }],
    ['an array of targets', ['@a/core']]
  ])('imports that package, in both scans: %s', (_, target) => {
    const root = pair({
      'packages/core/package.json': { name: '@a/core', type: 'module', exports: TYPED_EXPORT },
      'packages/app/package.json': {
        name: 'app',
        type: 'module',
        dependencies: { '@a/core': 'workspace:*' },
        imports: { '#core': target }
      },
      'packages/app/src/a.ts': "import { x } from '#core'\n\nexport const y = x\n"
    })

    expect(both(root)).toEqual(same([['@a/core', ['@a/core']]]))
    expect(reachedBoth(root, ['packages/app/src/a.ts'])).toEqual({ fallback: ['@a/core'], typescript: ['@a/core'] })
  })
})

describe('a tsconfig that extends a package', () => {
  // @a/core is read from its source only under the source condition the extended file lists.
  const core = {
    'packages/core/package.json': {
      name: '@a/core',
      type: 'module',
      exports: { '.': { source: './src/index.ts', types: './dist/index.d.ts' } }
    }
  }
  const base = { compilerOptions: { strict: true, module: 'nodenext', customConditions: ['source'] } }

  it.each([
    ['the file its tsconfig field names', { name: '@cfg/base', tsconfig: 'base.json' }, 'base.json'],
    ['the file its exports name', { name: '@cfg/base', exports: { '.': './shared.json' } }, 'shared.json']
  ])('reads %s', (_, manifest, file) => {
    const root = pair({
      ...core,
      'node_modules/@cfg/base/package.json': manifest,
      [`node_modules/@cfg/base/${file}`]: base,
      'tsconfig.json': { extends: '@cfg/base' }
    })

    expect(both(root)).toEqual(same([]))
  })

  it('reads its tsconfig.json without either', () => {
    const root = pair({
      ...core,
      'node_modules/@cfg/base/package.json': { name: '@cfg/base' },
      'node_modules/@cfg/base/tsconfig.json': base,
      'tsconfig.json': { extends: '@cfg/base' }
    })

    expect(both(root)).toEqual(same([]))
  })
})

describe('a paths alias with the name of a workspace package', () => {
  const PACKAGES_HERE = ['packages/core', 'packages/util', 'packages/app']
  const ignored = makeIgnore(['**/fixtures/**'])
  const files = (helper: string, target: string, built = true): Files => ({
    'packages/core/package.json': { name: '@a/core', type: 'module', exports: TYPED_EXPORT },
    ...(built ? BUILT : {}),
    'packages/util/package.json': { name: '@a/util', type: 'module', exports: TYPED_EXPORT },
    'packages/app/package.json': {
      name: 'app',
      type: 'module',
      dependencies: { '@a/core': 'workspace:*', '@a/util': 'workspace:*' }
    },
    'packages/app/tsconfig.json': {
      compilerOptions: { strict: true, module: 'nodenext', paths: { '@a/core': [target] } }
    },
    'packages/app/src/entry.ts': "import { x } from '@a/core'\n\nexport const y = x\n",
    'packages/app/src/a.ts': 'export const a = 1\n',
    [`packages/app/${helper}`]: "export { x } from '@a/util'\n"
  })
  const run = (root: string, typescript: null | undefined) => {
    const whole = unbuiltWorkspacePackages(root, PACKAGES_HERE, typescript, undefined, { ignored })
    const narrowed = importedBy(root, ['packages/app/src/entry.ts'], whole, PACKAGES_HERE, undefined, typescript, {
      ignored
    })

    return { whole: summary(whole), narrowed: narrowed.map(entry => entry.name) }
  }
  const bothRuns = (root: string) => {
    const fallback = run(root, null)

    linkTypescript(root)

    return { fallback, typescript: run(root, undefined) }
  }

  it.each([
    ['a checked file', 'src/helper.ts'],
    ['an ignored file', 'fixtures/helper.ts']
  ])('leads to the local file it maps to, %s, not to the package', (_, helper) => {
    const root = pair(files(helper, `./${helper}`), { 'packages/app/node_modules/@a/core': 'packages/core' })
    const expected = { whole: [['@a/util', ['@a/util']]], narrowed: ['@a/util'] }

    expect(bothRuns(root)).toEqual({ fallback: expected, typescript: expected })
  })

  it.each([
    ['checked', makeIgnore([])],
    ['ignored', makeIgnore(['packages/core/src/**'])]
  ])("leads into the package's own source, %s, whose imports are followed", (_, ignoredHere) => {
    const root = pair(
      {
        ...files('src/helper.ts', '../core/src/index.ts', false),
        'packages/core/package.json': {
          name: '@a/core',
          type: 'module',
          exports: TYPED_EXPORT,
          dependencies: { '@a/util': 'workspace:*' }
        },
        'packages/core/src/index.ts': "export { x } from '@a/util'\n",
        'packages/app/src/helper.ts': 'export const h = 1\n'
      },
      {}
    )
    const runHere = (typescript: null | undefined) => {
      const whole = unbuiltWorkspacePackages(root, PACKAGES_HERE, typescript, undefined, { ignored: ignoredHere })
      const narrowed = importedBy(root, ['packages/app/src/entry.ts'], whole, PACKAGES_HERE, undefined, typescript, {
        ignored: ignoredHere
      })

      return { whole: summary(whole), narrowed: narrowed.map(entry => entry.name) }
    }
    const fallback = runHere(null)

    linkTypescript(root)

    const expected = { whole: [['@a/util', ['@a/util']]], narrowed: ['@a/util'] }

    expect({ fallback, typescript: runHere(undefined) }).toEqual({ fallback: expected, typescript: expected })
  })

  it("is the package when it maps to the package's own source, which needs no build", () => {
    const root = pair(
      {
        // Not built: the alias leads to the source, which TypeScript reads instead.
        ...files('src/helper.ts', '../core/src/index.ts', false),
        'packages/app/src/helper.ts': 'export const h = 1\n'
      },
      {}
    )
    const expected = { whole: [], narrowed: [] }

    expect(bothRuns(root)).toEqual({ fallback: expected, typescript: expected })
  })
})

describe('a relative import under rootDirs', () => {
  const files = {
    'packages/core/package.json': { name: '@a/core', type: 'module', exports: TYPED_EXPORT },
    'packages/app/tsconfig.json': {
      compilerOptions: { strict: true, module: 'nodenext', rootDirs: ['./src', './generated'] }
    },
    'packages/app/src/entry.ts': "export { x } from './helper.js'\n",
    'packages/app/generated/helper.ts': "export { x } from '@a/core'\n"
  }

  it.each([
    ['checked', makeIgnore([])],
    ['ignored', makeIgnore(['**/generated/**'])]
  ])('leads to the file under another root, %s', (_, ignored) => {
    const root = pair(files)
    const run = (typescript: null | undefined) => {
      const whole = unbuiltWorkspacePackages(root, PACKAGES, typescript, undefined, { ignored })
      const narrowed = importedBy(root, ['packages/app/src/entry.ts'], whole, PACKAGES, undefined, typescript, {
        ignored
      })

      return { whole: summary(whole), narrowed: narrowed.map(entry => entry.name) }
    }
    const fallback = run(null)

    linkTypescript(root)

    const expected = { whole: [['@a/core', ['@a/core']]], narrowed: ['@a/core'] }

    expect({ fallback, typescript: run(undefined) }).toEqual({ fallback: expected, typescript: expected })
  })
})

describe('a /// <reference path> directive', () => {
  it('includes the file it names, ignored or not, in both scans', () => {
    const ignored = makeIgnore(['**/fixtures/**'])
    const root = pair({
      'packages/core/package.json': { name: '@a/core', type: 'module', exports: TYPED_EXPORT },
      'packages/app/src/a.ts': '/// <reference path="../fixtures/helper.d.ts" />\nexport const y = 1\n',
      'packages/app/fixtures/helper.d.ts': "export { x } from '@a/core'\n"
    })
    const run = (typescript: null | undefined) => {
      const whole = unbuiltWorkspacePackages(root, PACKAGES, typescript, undefined, { ignored })
      const narrowed = importedBy(root, ['packages/app/src/a.ts'], whole, PACKAGES, undefined, typescript, { ignored })

      return { whole: summary(whole), narrowed: narrowed.map(entry => entry.name) }
    }
    const fallback = run(null)

    linkTypescript(root)

    const expected = { whole: [['@a/core', ['@a/core']]], narrowed: ['@a/core'] }

    expect({ fallback, typescript: run(undefined) }).toEqual({ fallback: expected, typescript: expected })
  })
})

describe('disableSourceOfProjectReferenceRedirect', () => {
  const files = (app: object, extra: Files = {}): Files => ({
    'packages/core/package.json': { name: '@a/core', type: 'module', exports: TYPED_EXPORT },
    'packages/core/tsconfig.json': {
      compilerOptions: { composite: true, outDir: 'dist', rootDir: 'src', module: 'nodenext' },
      include: ['src']
    },
    'packages/app/tsconfig.json': { references: [{ path: '../core' }], include: ['src'], ...app },
    ...extra
  })

  it.each([
    ['without it, the source counts', { compilerOptions: { module: 'nodenext' } }, {}, []],
    [
      'set, the declarations must be built',
      { compilerOptions: { module: 'nodenext', disableSourceOfProjectReferenceRedirect: true } },
      {},
      [['@a/core', ['@a/core']]]
    ],
    [
      'inherited from a base, the declarations must be built',
      { extends: './tsconfig.base.json', compilerOptions: { module: 'nodenext' } },
      { 'packages/app/tsconfig.base.json': { compilerOptions: { disableSourceOfProjectReferenceRedirect: true } } },
      [['@a/core', ['@a/core']]]
    ]
  ])('%s', (_, app, extra, expected) => {
    expect(both(pair(files(app, extra as Files)))).toEqual(same(expected as [string, string[]][]))
  })
})

describe('an import that resolves to a source file', () => {
  const PACKAGES_HERE = ['packages/core', 'packages/util', 'packages/app']
  const files = {
    'packages/util/package.json': { name: '@a/util', type: 'module', exports: TYPED_EXPORT },
    'packages/core/package.json': {
      name: '@a/core',
      type: 'module',
      exports: { '.': './src/index.ts' },
      dependencies: { '@a/util': 'workspace:*' }
    },
    'packages/core/src/index.ts': "export { x } from '@a/util'\n",
    'packages/app/src/entry.ts': "import { x } from '@a/core'\n\nexport const y = x\n"
  }

  it.each([
    ['checked', makeIgnore([])],
    ['ignored', makeIgnore(['packages/core/src/**'])]
  ])('is followed, %s, as the file TypeScript reads', (_, ignored) => {
    const root = pair(files, { ...LINKED, ...UTIL_LINKED })
    const run = (typescript: null | undefined) => {
      const whole = unbuiltWorkspacePackages(root, PACKAGES_HERE, typescript, undefined, { ignored })
      const narrowed = importedBy(root, ['packages/app/src/entry.ts'], whole, PACKAGES_HERE, undefined, typescript, {
        ignored
      })

      return { whole: summary(whole), narrowed: narrowed.map(entry => entry.name) }
    }
    const fallback = run(null)

    linkTypescript(root)

    const expected = { whole: [['@a/util', ['@a/util']]], narrowed: ['@a/util'] }

    expect({ fallback, typescript: run(undefined) }).toEqual({ fallback: expected, typescript: expected })
  })
})

describe('the tool config files ESLint lints without types', () => {
  const files = {
    'packages/core/package.json': { name: '@a/core', type: 'module', exports: TYPED_EXPORT },
    'packages/app/eslint.config.ts': "import type { X } from '@a/core'\n\nexport type Y = X\n",
    'packages/app/src/a.ts': 'export const a = 1\n'
  }

  it('are no root for ESLint, but are for Oxlint, whose oxlint-tsgolint types them', () => {
    const root = pair(files)

    expect(
      summary(unbuiltWorkspacePackages(root, PACKAGES, null, undefined, { untyped: isUntypedToolConfig }))
    ).toEqual([])
    expect(summary(unbuiltWorkspacePackages(root, PACKAGES, null, undefined, { engine: 'Oxlint' }))).toEqual([
      ['@a/core', ['@a/core']]
    ])
  })

  it('are followed when a checked file imports one', () => {
    const root = pair({ ...files, 'packages/app/src/a.ts': "export type { Y } from '../eslint.config.ts'\n" })

    expect(
      summary(unbuiltWorkspacePackages(root, PACKAGES, null, undefined, { untyped: isUntypedToolConfig }))
    ).toEqual([['@a/core', ['@a/core']]])
  })

  it('do not stop ESLint by themselves', async () => {
    const root = pair(
      {
        ...files,
        'package.json': { name: 'root', private: true, type: 'module' },
        'pnpm-workspace.yaml': 'packages:\n  - packages/*\n',
        'pawl.config.json': { engine: 'eslint', formatter: 'biome' }
      },
      {}
    )

    link(root, { eslint: true })
    linkTypescript(root)

    expect(eslintEngine.inspect(await loadProject(root)).issues).toEqual([])
  })
})

describe('the resolution options pawl reads itself', () => {
  const tsconfig = (options: object): Files => ({
    'packages/app/tsconfig.json': { compilerOptions: { strict: true, module: 'nodenext', ...options } }
  })

  describe('moduleSuffixes', () => {
    const core = {
      'packages/core/package.json': { name: '@a/core', type: 'module', exports: { '.': './src/main.js' } },
      'packages/core/src/main.native.ts': 'export const x = 1\n'
    }

    it.each([
      ['set', tsconfig({ moduleSuffixes: ['.native', ''] }), []],
      [
        'inherited',
        {
          'packages/app/tsconfig.base.json': { compilerOptions: { moduleSuffixes: ['.native', ''] } },
          'packages/app/tsconfig.json': { extends: './tsconfig.base.json', compilerOptions: { module: 'nodenext' } }
        },
        []
      ],
      ['not set', tsconfig({}), [['@a/core', ['@a/core']]]]
    ])('find the suffixed file before the plain one when %s', (_, files, expected) => {
      expect(both(pair({ ...core, ...(files as Files) }))).toEqual(same(expected as [string, string[]][]))
    })
  })

  // TypeScript 6 honours both options only under bundler resolution; Node resolution always reads both.
  const bundler = (options: object): Files => tsconfig({ module: 'preserve', moduleResolution: 'bundler', ...options })

  it('resolvePackageJsonExports: false reads a package as if it had no exports, under bundler resolution', () => {
    const core = {
      'packages/core/package.json': {
        name: '@a/core',
        type: 'module',
        types: './src/index.ts',
        exports: { '.': { types: './dist/index.d.ts' } }
      }
    }

    expect(both(pair({ ...core, ...bundler({ resolvePackageJsonExports: false }) }))).toEqual(same([]))
    expect(both(pair({ ...core, ...bundler({}) }))).toEqual(same([['@a/core', ['@a/core']]]))
    expect(both(pair({ ...core, ...tsconfig({ resolvePackageJsonExports: false }) }))).toEqual(
      same([['@a/core', ['@a/core']]])
    )
  })

  it('resolvePackageJsonImports: false turns # imports off, under bundler resolution', () => {
    const files = (options: object): Files => ({
      'packages/core/package.json': { name: '@a/core', type: 'module', exports: TYPED_EXPORT },
      'packages/app/package.json': {
        name: 'app',
        type: 'module',
        dependencies: { '@a/core': 'workspace:*' },
        imports: { '#helper': './fixtures/helper.ts' }
      },
      'packages/app/src/entry.ts': "export { x } from '#helper'\n",
      'packages/app/src/a.ts': 'export const a = 1\n',
      'packages/app/fixtures/helper.ts': "export { x } from '@a/core'\n",
      ...bundler(options)
    })

    expect(reachedBoth(pair(files({ resolvePackageJsonImports: false })), ['packages/app/src/entry.ts'])).toEqual({
      fallback: [],
      typescript: []
    })
    expect(reachedBoth(pair(files({})), ['packages/app/src/entry.ts'])).toEqual({
      fallback: ['@a/core'],
      typescript: ['@a/core']
    })
  })

  it('baseUrl resolves a bare name to a file below it', () => {
    const root = pair({
      'packages/core/package.json': { name: '@a/core', type: 'module', exports: TYPED_EXPORT },
      ...tsconfig({ baseUrl: '.', ignoreDeprecations: '6.0' }),
      'packages/app/src/entry.ts': "export { x } from 'lib/helper.js'\n",
      'packages/app/src/a.ts': 'export const a = 1\n',
      'packages/app/lib/helper.ts': "export { x } from '@a/core'\n"
    })

    expect(reachedBoth(root, ['packages/app/src/entry.ts'])).toEqual({ fallback: ['@a/core'], typescript: ['@a/core'] })
  })
})

describe('an import that resolves to a built declaration', () => {
  const PACKAGES_HERE = ['packages/core', 'packages/util', 'packages/app']

  it.each([
    ['checked', makeIgnore([])],
    ['ignored', makeIgnore(['packages/core/**'])]
  ])('follows what it re-exports, %s, whatever kind of dependency that is', (_, ignored) => {
    const root = pair(
      {
        'packages/util/package.json': { name: '@a/util', type: 'module', exports: TYPED_EXPORT },
        'packages/core/package.json': {
          name: '@a/core',
          type: 'module',
          exports: TYPED_EXPORT,
          devDependencies: { '@a/util': 'workspace:*' }
        },
        'packages/core/src/index.ts': 'export const x = 1\n',
        'packages/core/dist/index.d.ts': "export * from '@a/util'\n",
        'packages/app/src/entry.ts': "import { x } from '@a/core'\n\nexport const y = x\n"
      },
      { ...LINKED, ...UTIL_LINKED }
    )
    const run = (typescript: null | undefined) => {
      const whole = unbuiltWorkspacePackages(root, PACKAGES_HERE, typescript, undefined, { ignored })
      const narrowed = importedBy(root, ['packages/app/src/entry.ts'], whole, PACKAGES_HERE, undefined, typescript, {
        ignored
      })

      return { whole: summary(whole), narrowed: narrowed.map(entry => entry.name) }
    }
    const fallback = run(null)

    linkTypescript(root)

    const expected = { whole: [['@a/util', ['@a/util']]], narrowed: ['@a/util'] }

    expect({ fallback, typescript: run(undefined) }).toEqual({ fallback: expected, typescript: expected })
  })
})

describe('a conditional # import whose package target does not resolve', () => {
  it('passes to the next target, as TypeScript does, in both scans', () => {
    const root = pair({
      'packages/core/package.json': { name: '@a/core', type: 'module', exports: TYPED_EXPORT },
      'packages/app/package.json': {
        name: 'app',
        type: 'module',
        dependencies: { '@a/core': 'workspace:*' },
        imports: { '#core': { types: '@a/core', default: './src/helper.ts' } }
      },
      'packages/app/src/a.ts': "import { x } from '#core'\n\nexport const y = x\n",
      'packages/app/src/helper.ts': 'export const x = 1\n'
    })

    expect(both(root)).toEqual(same([]))
    expect(reachedBoth(root, ['packages/app/src/a.ts'])).toEqual({ fallback: [], typescript: [] })
  })
})

describe('root config files past the default project limit', () => {
  // Nine root configs outside every tsconfig: the ninth, i.config.ts, is linted without types.
  const configs = Object.fromEntries(
    ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map(name => [`${name}.config.ts`, 'export default {}\n'])
  )
  const repo = (extra: Files = {}): string =>
    pair(
      {
        'package.json': { name: 'root', private: true, type: 'module', devDependencies: { '@a/core': 'workspace:*' } },
        'pnpm-workspace.yaml': 'packages:\n  - packages/*\n',
        'pawl.config.json': { engine: 'eslint', formatter: 'biome' },
        'tsconfig.json': { compilerOptions: { strict: true, module: 'nodenext' }, include: ['packages'] },
        'packages/core/package.json': { name: '@a/core', type: 'module', exports: TYPED_EXPORT },
        'packages/app/src/a.ts': 'export const a = 1\n',
        ...configs,
        'i.config.ts': "import type { X } from '@a/core'\n\nexport type Y = X\n",
        ...extra
      },
      {}
    )
  const unbuiltCodes = async (root: string): Promise<string[]> =>
    eslintEngine.inspect(await loadProject(root)).issues.map(issue => issue.code)

  it('do not stop ESLint, which lints them without types, for the whole repo or the root scope', async () => {
    const root = repo()

    link(root, { eslint: true })
    linkTypescript(root)

    expect(await unbuiltCodes(root)).toEqual([])

    spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: root })
    spawnSync('git', ['add', '-A'], { cwd: root })

    const result = await check({ root, scope: 'root' })

    expect(result.setup.map(issue => issue.code)).not.toContain('workspace-unbuilt')
  }, 60_000)

  it('also treats the ninth config as untyped when TypeScript comes from the toolkit', async () => {
    const root = repo()
    const toolkit = join(root, 'node_modules', TOOLKIT_PACKAGE)
    write(toolkit, { 'package.json': { name: TOOLKIT_PACKAGE } })
    linkTypescript(toolkit)

    expect(await unbuiltCodes(root)).toEqual([])
  })

  it('still stop it when a typed file imports one', async () => {
    const root = repo({ 'packages/app/src/a.ts': "export type { Y } from '../../../i.config.ts'\n" })

    link(root, { eslint: true })
    linkTypescript(root)

    expect(await unbuiltCodes(root)).toEqual(['workspace-unbuilt'])
  })
})

describe('the relative edges of a file', () => {
  const ignored = makeIgnore(['**/fixtures/**'])
  const files = (source: string): Files => ({
    'packages/core/package.json': { name: '@a/core', type: 'module', exports: TYPED_EXPORT },
    'packages/app/src/a.ts': source,
    'packages/app/fixtures/helper.ts': "export const x = 1\nexport { x as y } from '@a/core'\n"
  })
  // The whole-repo scan with the fixtures ignored, by pawl's own reading and by TypeScript 6.
  const reported = (source: string) => {
    const root = pair(files(source))
    const scan = (typescript: null | undefined): [string, string[]][] =>
      summary(unbuiltWorkspacePackages(root, PACKAGES, typescript, undefined, { ignored }))
    const fallback = scan(null)

    linkTypescript(root)

    return { fallback, typescript: scan(undefined) }
  }

  it('are no quoted path in a string', () => {
    expect(reported("export const fixturePath = '../fixtures/helper.ts'\n")).toEqual(same([]))
  })

  it.each([
    ["import '../fixtures/helper.js'\n"],
    ["import { x } from '../fixtures/helper.js'\nexport const z = x\n"],
    ["export * from '../fixtures/helper.js'\n"],
    ["export const load = () => import('../fixtures/helper.js')\n"],
    ["import helper = require('../fixtures/helper.js')\nexport const z = helper\n"],
    ["export const helper = require('../fixtures/helper.js')\n"]
  ])('are every module specifier: %s', source => {
    expect(reported(source)).toEqual(same([['@a/core', ['@a/core']]]))
  })
})

describe('a relative import of a folder with a package.json', () => {
  it('reads the file its types field names before its index', () => {
    const ignored = makeIgnore(['**/fixtures/**'])
    const root = pair({
      'packages/core/package.json': { name: '@a/core', exports: TYPED_EXPORT },
      // A CommonJS consumer, where TypeScript resolves a folder import.
      'packages/app/package.json': { name: 'app', dependencies: { '@a/core': 'workspace:*' } },
      'packages/app/src/a.ts': "export { x } from '../fixtures/helper'\n",
      'packages/app/fixtures/helper/package.json': { types: 'actual.d.ts' },
      'packages/app/fixtures/helper/actual.d.ts': "export { x } from '@a/core'\n"
    })
    const run = (typescript: null | undefined) => {
      const whole = unbuiltWorkspacePackages(root, PACKAGES, typescript, undefined, { ignored })
      const narrowed = importedBy(root, ['packages/app/src/a.ts'], whole, PACKAGES, undefined, typescript, { ignored })

      return { whole: summary(whole), narrowed: narrowed.map(entry => entry.name) }
    }
    const fallback = run(null)

    linkTypescript(root)

    const expected = { whole: [['@a/core', ['@a/core']]], narrowed: ['@a/core'] }

    expect({ fallback, typescript: run(undefined) }).toEqual({ fallback: expected, typescript: expected })
  })
})

describe('a single type-aware rule the policy gives ESLint', () => {
  it('needs the types of workspace packages, without the typescript pack', async () => {
    const root = pair(
      {
        'package.json': { name: 'root', private: true, type: 'module' },
        'pnpm-workspace.yaml': 'packages:\n  - packages/*\n',
        'pawl.config.json': { engine: 'oxlint', rules: { '@typescript-eslint/no-floating-promises': 'error' } },
        // ESLint runs next to Oxlint where the project keeps an ESLint config.
        'eslint.config.js': 'export default []\n',
        'packages/core/package.json': { name: '@a/core', type: 'module', exports: TYPED_EXPORT }
      },
      {}
    )

    link(root, { eslint: true })
    linkTypescript(root)

    const project = await loadProject(root)

    expect(project.tools.eslint).toBe(true)
    expect(eslintEngine.inspect(project).issues.map(issue => issue.code)).toEqual(['workspace-unbuilt'])
  })
})

describe('a # import in folders with package.json files of their own', () => {
  it('is answered per importing folder, each with its own imports map', () => {
    const ignored = makeIgnore(['**/fixtures/**'])
    const map = { imports: { '#helper': './fixtures/helper.ts' } }
    const root = pair({
      'packages/core/package.json': { name: '@a/core', type: 'module', exports: TYPED_EXPORT },
      'packages/app/src/a.ts': 'export const a = 1\n',
      'packages/app/one/package.json': { type: 'module', ...map },
      'packages/app/one/x.ts': "export { h } from '#helper'\n",
      'packages/app/one/fixtures/helper.ts': 'export const h = 1\n',
      'packages/app/two/package.json': { type: 'module', ...map },
      'packages/app/two/x.ts': "export { h } from '#helper'\n",
      'packages/app/two/fixtures/helper.ts': "export { x as h } from '@a/core'\n"
    })
    const run = (typescript: null | undefined) => {
      const whole = unbuiltWorkspacePackages(root, PACKAGES, typescript, undefined, { ignored })
      const narrowed = (file: string): string[] =>
        importedBy(root, [file], whole, PACKAGES, undefined, typescript, { ignored }).map(entry => entry.name)

      return { whole: summary(whole), one: narrowed('packages/app/one/x.ts'), two: narrowed('packages/app/two/x.ts') }
    }
    const fallback = run(null)

    linkTypescript(root)

    const expected = { whole: [['@a/core', ['@a/core']]], one: [], two: ['@a/core'] }

    expect({ fallback, typescript: run(undefined) }).toEqual({ fallback: expected, typescript: expected })
  })
})

describe('a tsconfig types entry', () => {
  // The root tsconfig loads @a/core through types; packages/app, which it governs, imports nothing,
  // and finds the unbuilt workspace @a/core linked in its own node_modules.
  const files = (rootCopy: Files): Files => ({
    'tsconfig.json': { compilerOptions: { strict: true, module: 'nodenext', types: ['@a/core'] } },
    'packages/core/package.json': { name: '@a/core', version: '2.0.0', type: 'module', exports: TYPED_EXPORT },
    'packages/app/src/a.ts': 'export const y = 1\n',
    ...rootCopy
  })
  const published = {
    'node_modules/@a/core/package.json': { name: '@a/core', version: '1.0.0', type: 'module', exports: TYPED_EXPORT },
    'node_modules/@a/core/dist/index.d.ts': 'export declare const x: number\n'
  }

  it('is resolved from the tsconfig folder: the built copy installed there, not the one beside the file', () => {
    expect(both(pair(files(published)))).toEqual(same([]))
    expect(reachedBoth(pair(files(published)), ['packages/app/src/a.ts'])).toEqual({ fallback: [], typescript: [] })
  })

  it('needs the build when what the tsconfig folder finds is the workspace package', () => {
    const root = pair(files({}), { ...LINKED, 'node_modules/@a/core': 'packages/core' })

    expect(both(root)).toEqual(same([['@a/core', ['@a/core']]]))
  })

  it('leaves a reference directive to the folder of its own file', () => {
    // Nothing is installed at the root, so only the directive's folder finds @a/core.
    const root = pair(files({ 'packages/app/src/a.ts': '/// <reference types="@a/core" />\nexport const y = 1\n' }))

    expect(both(root)).toEqual(same([['@a/core', ['@a/core']]]))
  })
})

describe('copies of a package in node_modules folders further up', () => {
  const core = { name: '@a/core', type: 'module', exports: TYPED_EXPORT }
  const copy = (at: string, built: boolean): Files => ({
    [`${at}/package.json`]: { ...core, version: '1.0.0' },
    ...(built ? { [`${at}/dist/index.d.ts`]: 'export declare const x: number\n' } : {})
  })
  const layout = (source: string, files: Files, links: Record<string, string>): string =>
    pair(
      { 'packages/core/package.json': { ...core, version: '2.0.0' }, 'packages/app/src/a.ts': source, ...files },
      links
    )
  const IMPORT = "import { x } from '@a/core'\n\nexport const y = x\n"
  const DIRECTIVE = '/// <reference types="@a/core" />\nexport const y = 1\n'

  it.each([
    ['an import', IMPORT],
    ['a reference directive', DIRECTIVE]
  ])('lead %s past the unbuilt workspace link beside the file to the built copy above it', (_, source) => {
    const root = layout(source, copy('node_modules/@a/core', true), LINKED)

    expect(both(root)).toEqual(same([]))
    expect(reachedBoth(root, ['packages/app/src/a.ts'])).toEqual({ fallback: [], typescript: [] })
  })

  it.each([
    ['an import', IMPORT],
    ['a reference directive', DIRECTIVE]
  ])('need the build when %s passes a copy without types to the workspace link above it', (_, source) => {
    const root = layout(source, copy('packages/app/node_modules/@a/core', false), {
      'node_modules/@a/core': 'packages/core'
    })

    expect(both(root)).toEqual(same([['@a/core', ['@a/core']]]))
  })

  it('need no build when every copy it passes is an installed one without types', () => {
    const root = layout(
      IMPORT,
      { ...copy('packages/app/node_modules/@a/core', false), ...copy('node_modules/@a/core', false) },
      {}
    )

    expect(both(root)).toEqual(same([]))
  })
})

describe('a package that imports itself by its own name', () => {
  const PACKAGES_HERE = ['packages/core', 'packages/util', 'packages/app']
  const ignored = makeIgnore(['**/dist/**'])
  // @a/core@2's tests import @a/core; its built declaration re-exports the unbuilt @a/util, and an
  // independent, built @a/core@1 is installed at the root, which packages/app finds.
  const root = (): string =>
    pair(
      {
        'packages/util/package.json': { name: '@a/util', type: 'module', exports: TYPED_EXPORT },
        'packages/core/package.json': {
          name: '@a/core',
          version: '2.0.0',
          type: 'module',
          exports: TYPED_EXPORT,
          dependencies: { '@a/util': 'workspace:*' }
        },
        'packages/core/src/index.ts': "export * from '@a/util'\n",
        'packages/core/dist/index.d.ts': "export * from '@a/util'\n",
        'packages/core/test/index.test.ts': "import { x } from '@a/core'\n\nexport const y = x\n",
        'packages/app/package.json': { name: 'app', type: 'module', dependencies: { '@a/core': '^1.0.0' } },
        'node_modules/@a/core/package.json': {
          name: '@a/core',
          version: '1.0.0',
          type: 'module',
          exports: TYPED_EXPORT
        },
        'node_modules/@a/core/dist/index.d.ts': 'export declare const x: number\n'
      },
      UTIL_LINKED
    )
  const run = (files: readonly string[]) => {
    const at = root()
    const scan = (typescript: null | undefined) => {
      const whole = unbuiltWorkspacePackages(at, PACKAGES_HERE, typescript, undefined, { ignored })
      const narrowed = importedBy(at, files, whole, PACKAGES_HERE, undefined, typescript, { ignored })

      return { whole: summary(whole), narrowed: narrowed.map(entry => entry.name) }
    }
    const fallback = scan(null)

    linkTypescript(at)

    return { fallback, typescript: scan(undefined) }
  }

  it('reads its own declaration through its exports, before the copy an install put above it', () => {
    const expected = { whole: [['@a/util', ['@a/util']]], narrowed: ['@a/util'] }

    expect(run(['packages/core/test/index.test.ts'])).toEqual({ fallback: expected, typescript: expected })
  })

  it('leaves a file of another package to the installed copy', () => {
    const expected = { whole: [['@a/util', ['@a/util']]], narrowed: [] }

    expect(run(['packages/app/src/a.ts'])).toEqual({ fallback: expected, typescript: expected })
  })
})

describe('a package a tsconfig loads through types', () => {
  it('is imported by every file under that tsconfig, in both scans', () => {
    const root = pair({
      'packages/core/package.json': { name: '@a/core', type: 'module', exports: TYPED_EXPORT },
      'packages/app/tsconfig.json': { compilerOptions: { strict: true, module: 'nodenext', types: ['@a/core'] } },
      'packages/app/src/a.ts': 'export const a = 1\n'
    })

    expect(both(root)).toEqual(same([['@a/core', ['@a/core']]]))
    expect(reachedBoth(root, ['packages/app/src/a.ts'])).toEqual({ fallback: ['@a/core'], typescript: ['@a/core'] })
  })
})

describe('a type reference', () => {
  const typesPackage = (name: string, dir: string, built: boolean): Files => ({
    [`packages/${dir}/package.json`]: { name, types: './index.d.ts' },
    ...(built ? { [`packages/${dir}/index.d.ts`]: 'export declare const t: number\n' } : {})
  })
  const run = (name: string, dir: string, folder: string, reference: 'types' | 'directive', built = false) => {
    const files: Files = {
      'packages/core/package.json': { name: '@a/core', type: 'module', exports: TYPED_EXPORT },
      ...BUILT,
      ...typesPackage(`@types/${folder}`, dir, built),
      'packages/app/tsconfig.json': {
        compilerOptions: { strict: true, module: 'nodenext', ...(reference === 'types' ? { types: [name] } : {}) }
      },
      'packages/app/src/a.ts':
        reference === 'directive' ? `/// <reference types="${name}" />\nexport const a = 1\n` : 'export const a = 1\n'
    }
    const packages = ['packages/core', `packages/${dir}`, 'packages/app']
    const root = pair(files, { ...LINKED, [`packages/app/node_modules/@types/${folder}`]: `packages/${dir}` })
    const scan = (typescript: null | undefined) => {
      const whole = unbuiltWorkspacePackages(root, packages, typescript)
      const narrowed = importedBy(root, ['packages/app/src/a.ts'], whole, packages, undefined, typescript)

      return { whole: summary(whole), narrowed: narrowed.map(entry => entry.name) }
    }
    const fallback = scan(null)

    linkTypescript(root)

    return { fallback, typescript: scan(undefined) }
  }
  const unbuilt = (name: string) => ({ whole: [[name, [name]]], narrowed: [name] })

  it.each(['types', 'directive'] as const)('selects the @types package in a type root, by %s', reference => {
    const expected = unbuilt('@types/custom')

    expect(run('custom', 'types-custom', 'custom', reference)).toEqual({ fallback: expected, typescript: expected })
  })

  it('maps a scoped name to its @types folder', () => {
    const expected = unbuilt('@types/scope__lib')

    expect(run('@scope/lib', 'types-scope-lib', 'scope__lib', 'types')).toEqual({
      fallback: expected,
      typescript: expected
    })
  })

  it('needs nothing once the @types package is built', () => {
    const expected = { whole: [], narrowed: [] }

    expect(run('custom', 'types-custom', 'custom', 'types', true)).toEqual({ fallback: expected, typescript: expected })
  })
})

describe('a type reference and a paths entry for its package', () => {
  it('ignores paths, as type reference resolution never reads them', () => {
    const root = pair(
      {
        'packages/core/package.json': { name: '@a/core', type: 'module', exports: TYPED_EXPORT },
        ...BUILT,
        'packages/types-custom/package.json': { name: '@types/custom', types: './index.d.ts' },
        'packages/app/tsconfig.json': {
          compilerOptions: {
            strict: true,
            module: 'nodenext',
            types: ['custom'],
            paths: { '@types/custom': ['./helper.ts'] }
          }
        },
        'packages/app/helper.ts': 'export const h = 1\n',
        'packages/app/src/a.ts': 'export const a = 1\n'
      },
      { ...LINKED, 'packages/app/node_modules/@types/custom': 'packages/types-custom' }
    )

    expect(both(root, ['packages/core', 'packages/types-custom', 'packages/app'])).toEqual(
      same([['@types/custom', ['@types/custom']]])
    )
  })
})

describe('the type packages a tsconfig loads by itself', () => {
  const PACKAGES_HERE = ['packages/core', 'packages/types-custom', 'packages/app']
  const repo = (types: string[] | undefined, built = false, extra: Files = {}): string =>
    pair(
      {
        'packages/core/package.json': { name: '@a/core', type: 'module', exports: TYPED_EXPORT },
        ...BUILT,
        'packages/types-custom/package.json': { name: '@types/custom', types: './index.d.ts' },
        ...(built ? { 'packages/types-custom/index.d.ts': 'export declare const t: number\n' } : {}),
        'packages/app/tsconfig.json': {
          compilerOptions: { strict: true, module: 'nodenext', ...(types === undefined ? {} : { types }) }
        },
        'packages/app/src/a.ts': 'export const a = 1\n',
        ...extra
      },
      { ...LINKED, 'packages/app/node_modules/@types/custom': 'packages/types-custom' }
    )
  const reported: [string, string[]][] = [['@types/custom', ['@types/custom']]]

  it("are every package in the type roots for types: ['*']", () => {
    expect(both(repo(['*']), PACKAGES_HERE)).toEqual(same(reported))
  })

  it('are none once the package is built', () => {
    expect(both(repo(['*'], true), PACKAGES_HERE)).toEqual(same([]))
  })

  it('are none without types from TypeScript 6 on, as TypeScript 6 loads none', () => {
    expect(both(repo(undefined), PACKAGES_HERE)).toEqual(same([]))
  })

  it('are every package in the type roots without types in TypeScript 5', () => {
    const root = repo(undefined, false, {
      'node_modules/typescript/package.json': { name: 'typescript', version: '5.9.3' }
    })

    expect(summary(unbuiltWorkspacePackages(root, PACKAGES_HERE, null))).toEqual(reported)
  })
})

describe('the mode of a type reference', () => {
  const dual = { '.': { import: { types: './dist/index.d.mts' }, require: { types: './dist/index.d.cts' } } }
  const repo = (built: 'mts' | 'cts', files: Files): string =>
    pair({
      'packages/core/package.json': { name: '@a/core', exports: dual },
      [`packages/core/dist/index.d.${built}`]: 'export declare const x: number\n',
      ...files
    })
  const directive = (mode: string, type?: string): Files => ({
    'packages/app/package.json': {
      name: 'app',
      dependencies: { '@a/core': 'workspace:*' },
      ...(type === undefined ? {} : { type })
    },
    'packages/app/src/a.ts': `/// <reference types="@a/core" resolution-mode="${mode}" />\nexport const a = 1\n`
  })
  const reported: [string, string[]][] = [['@a/core', ['@a/core']]]

  it('is its resolution-mode attribute: import in a CommonJS file', () => {
    expect(both(repo('mts', directive('import')))).toEqual(same([]))
    expect(both(repo('cts', directive('import')))).toEqual(same(reported))
  })

  it('is its resolution-mode attribute: require in an ESM file', () => {
    expect(both(repo('cts', directive('require', 'module')))).toEqual(same([]))
    expect(both(repo('mts', directive('require', 'module')))).toEqual(same(reported))
  })

  it('is require for a tsconfig types entry under Node resolution, import under bundler resolution', () => {
    const types = (options: object): Files => ({
      'packages/app/tsconfig.json': { compilerOptions: { strict: true, types: ['@a/core'], ...options } },
      'packages/app/src/a.ts': 'export const a = 1\n'
    })

    expect(both(repo('cts', types({ module: 'nodenext' })))).toEqual(same([]))
    expect(both(repo('mts', types({ module: 'nodenext' })))).toEqual(same(reported))
    expect(both(repo('mts', types({ module: 'preserve', moduleResolution: 'bundler' })))).toEqual(same([]))
  })
})

describe('a file two tsconfigs could own', () => {
  it("is resolved with the options of the program that reads it, not its own tsconfig's", () => {
    const ignored = makeIgnore(['shared/**'])
    const root = pair(
      {
        'packages/core/package.json': { name: '@a/core', type: 'module', exports: TYPED_EXPORT },
        'packages/app/src/a.ts': "export { x } from '../../../shared/helper.js'\n",
        // Only shared/tsconfig.json maps @a/core to its source; the app's program does not.
        'shared/tsconfig.json': {
          compilerOptions: { strict: true, module: 'nodenext', paths: { '@a/core': ['../packages/core/src/index.ts'] } }
        },
        'shared/helper.ts': "export { x } from '@a/core'\n"
      },
      { ...LINKED, 'node_modules/@a/core': 'packages/core' }
    )
    const run = (typescript: null | undefined) => {
      const whole = unbuiltWorkspacePackages(root, PACKAGES, typescript, undefined, { ignored })
      const narrowed = importedBy(root, ['packages/app/src/a.ts'], whole, PACKAGES, undefined, typescript, { ignored })

      return { whole: summary(whole), narrowed: narrowed.map(entry => entry.name) }
    }
    const fallback = run(null)

    linkTypescript(root)

    const expected = { whole: [['@a/core', ['@a/core']]], narrowed: ['@a/core'] }

    expect({ fallback, typescript: run(undefined) }).toEqual({ fallback: expected, typescript: expected })
  })
})

describe('a local type package', () => {
  const ignored = makeIgnore(['**/types/**'])
  const files = (app: Files): Files => ({
    'packages/core/package.json': { name: '@a/core', type: 'module', exports: TYPED_EXPORT },
    'packages/app/types/custom/index.d.ts': "export { x } from '@a/core'\n",
    ...app
  })
  const run = (root: string) => {
    const scan = (typescript: null | undefined) => {
      const whole = unbuiltWorkspacePackages(root, PACKAGES, typescript, undefined, { ignored })
      const narrowed = importedBy(root, ['packages/app/src/a.ts'], whole, PACKAGES, undefined, typescript, { ignored })

      return { whole: summary(whole), narrowed: narrowed.map(entry => entry.name) }
    }
    const fallback = scan(null)

    linkTypescript(root)

    return { fallback, typescript: scan(undefined) }
  }
  const expected = { whole: [['@a/core', ['@a/core']]], narrowed: ['@a/core'] }

  it.each([
    ['types entry', { types: ['custom'] }, 'export const a = 1\n'],
    ['reference directive', {}, '/// <reference types="custom" />\nexport const a = 1\n']
  ])('is read for what its declaration imports, by a %s', (_, types, source) => {
    const root = pair(
      files({
        'packages/app/tsconfig.json': {
          compilerOptions: { strict: true, module: 'nodenext', typeRoots: ['./types'], ...types }
        },
        'packages/app/src/a.ts': source
      })
    )

    expect(run(root)).toEqual({ fallback: expected, typescript: expected })
  })
})

describe('an installed type package that re-exports a workspace package', () => {
  const files = (app: Files): Files => ({
    'packages/core/package.json': { name: '@a/core', type: 'module', exports: TYPED_EXPORT },
    'node_modules/@types/wrapper/package.json': {
      name: '@types/wrapper',
      version: '1.0.0',
      types: './index.d.ts',
      dependencies: { '@a/core': '*' }
    },
    'node_modules/@types/wrapper/index.d.ts': "export { x } from '@a/core'\n",
    ...app
  })
  const run = (root: string) => {
    const scan = (typescript: null | undefined) => {
      const whole = unbuiltWorkspacePackages(root, PACKAGES, typescript)
      const narrowed = importedBy(root, ['packages/app/src/a.ts'], whole, PACKAGES, undefined, typescript)

      return { whole: summary(whole), narrowed: narrowed.map(entry => entry.name) }
    }
    const fallback = scan(null)

    linkTypescript(root)

    return { fallback, typescript: scan(undefined) }
  }

  it.each([
    ['types entry', { types: ['wrapper'] }, 'export const a = 1\n'],
    ['reference directive', {}, '/// <reference types="wrapper" />\nexport const a = 1\n']
  ])('is read for what its declaration imports, by a %s', (_, types, source) => {
    const root = pair(
      files({
        'tsconfig.json': { compilerOptions: { strict: true, module: 'nodenext', ...types } },
        'packages/app/src/a.ts': source
      }),
      { 'node_modules/@a/core': 'packages/core' }
    )
    const expected = { whole: [['@a/core', ['@a/core']]], narrowed: ['@a/core'] }

    expect(run(root)).toEqual({ fallback: expected, typescript: expected })
  })

  it('is read for an ordinary import of a package installed only as its types', () => {
    const root = pair(
      files({
        'tsconfig.json': { compilerOptions: { strict: true, module: 'nodenext', types: [] } },
        'packages/app/src/a.ts': "export { x } from 'wrapper'\n"
      }),
      { 'node_modules/@a/core': 'packages/core' }
    )
    const expected = { whole: [['@a/core', ['@a/core']]], narrowed: ['@a/core'] }

    expect(run(root)).toEqual({ fallback: expected, typescript: expected })
  })

  it('needs nothing once the workspace package is built', () => {
    const root = pair(
      files({
        ...BUILT,
        'tsconfig.json': { compilerOptions: { strict: true, module: 'nodenext', types: ['wrapper'] } },
        'packages/app/src/a.ts': 'export const a = 1\n'
      }),
      { 'node_modules/@a/core': 'packages/core' }
    )
    const none = { whole: [], narrowed: [] }

    expect(run(root)).toEqual({ fallback: none, typescript: none })
  })
})

describe('the JSX runtime TypeScript imports by itself', () => {
  const runtimes = (dist: string): Record<string, object> =>
    Object.fromEntries(
      ['jsx-runtime', 'jsx-dev-runtime'].map(name => [
        `./${name}`,
        { types: `./${dist}/${name}.d.ts`, default: `./${dist}/${name}.js` }
      ])
    )
  const core = { name: '@a/core', type: 'module', exports: { ...TYPED_EXPORT, ...runtimes('dist') } }
  const built = {
    ...BUILT,
    'packages/core/dist/jsx-runtime.d.ts': 'export declare const jsx: unknown\n',
    'packages/core/dist/jsx-dev-runtime.d.ts': 'export declare const jsxDEV: unknown\n'
  }
  // packages/app imports nothing from @a/core: its only use of it is the JSX of view.tsx.
  const app = (compilerOptions: object, view: string, files: Files = {}): string =>
    pair({
      'packages/core/package.json': core,
      'packages/app/tsconfig.json': { compilerOptions: { strict: true, module: 'nodenext', ...compilerOptions } },
      'packages/app/src/a.ts': 'export const y = 1\n',
      'packages/app/src/view.tsx': view,
      ...files
    })
  const run = (root: string) => {
    const scan = (typescript: null | undefined) => {
      const whole = unbuiltWorkspacePackages(root, PACKAGES, typescript)
      const narrowed = importedBy(root, ['packages/app/src/view.tsx'], whole, PACKAGES, undefined, typescript)

      return { whole: summary(whole), narrowed: narrowed.map(entry => entry.name) }
    }
    const fallback = scan(null)

    linkTypescript(root)

    return { fallback, typescript: scan(undefined) }
  }
  const VIEW = 'export const view = <div />\n'
  const reported = (specifier: string) => {
    const expected = { whole: [['@a/core', [specifier]]], narrowed: ['@a/core'] }

    return { fallback: expected, typescript: expected }
  }
  const none = { fallback: { whole: [], narrowed: [] }, typescript: { whole: [], narrowed: [] } }

  it.each([
    ['react-jsx', '@a/core/jsx-runtime'],
    ['react-jsxdev', '@a/core/jsx-dev-runtime']
  ])('is the jsxImportSource runtime under jsx: %s, though nothing imports it', (jsx, specifier) => {
    expect(run(app({ jsx, jsxImportSource: '@a/core' }, VIEW))).toEqual(reported(specifier))
  })

  it('is the source an @jsxImportSource pragma names, before the tsconfig, and react without either', () => {
    const pragma = `/** @jsxImportSource @a/core */\n${VIEW}`

    expect(run(app({ jsx: 'react-jsx', jsxImportSource: 'preact' }, pragma))).toEqual(reported('@a/core/jsx-runtime'))
    // react/jsx-runtime is not installed: nothing to follow, and nothing a narrowed check cannot place.
    expect(run(app({ jsx: 'react-jsx' }, VIEW))).toEqual(none)
  })

  it('is none under @jsxRuntime classic', () => {
    expect(run(app({ jsx: 'react-jsx', jsxImportSource: '@a/core' }, `/** @jsxRuntime classic */\n${VIEW}`))).toEqual(
      none
    )
  })

  it('needs nothing once the runtime is built', () => {
    expect(run(app({ jsx: 'react-jsx', jsxImportSource: '@a/core' }, VIEW, built))).toEqual(none)
  })
})

describe('JSX text in a .tsx file', () => {
  it('is no import, as code shown in a <pre>', () => {
    const root = pair({
      'packages/core/package.json': { name: '@a/core', type: 'module', exports: TYPED_EXPORT },
      'packages/app/src/a.ts': 'export const a = 1\n',
      'packages/app/src/view.tsx': "export const View = () => <pre>require('@a/core')</pre>\n"
    })

    expect(both(root)).toEqual(same([]))
  })
})

describe('types and type arguments in a .tsx file', () => {
  const core = { 'packages/core/package.json': { name: '@a/core', type: 'module', exports: TYPED_EXPORT } }

  it.each([
    ['a generic function type', 'export type Identity = <T>(value: T) => T\n'],
    ['a quoted > in type arguments', "declare function Select<T>(props: {}): null\nexport const v = <Select<'>'> />\n"],
    ['a generic function return type', 'export function factory(): <T>(value: T) => T { return x => x }\n'],
    ['a generic member type in an interface', 'export interface Factory { create: <T>(value: T) => T }\n'],
    [
      'type arguments after a space',
      'declare function Select<T>(props: {}): null\nexport const v = <Select <string> />\n'
    ],
    ['a generic function type in type arguments', 'export let callbacks: Array<<T>(value: T) => T>;\n'],
    ['nested type arguments', 'export let later: Promise<Array<<T>(x: T) => T>> | undefined\n'],
    ['a comment in type parameters', 'export const id = <T /* comment */,>(value: T) => value\n'],
    ['a comment right after the < of type parameters', 'export const id = < /* c */ T,>(v: T) => v\n'],
    ['a division by a name beyond ASCII', 'const café = 4\nexport const half = café / 2; '],
    ['an annotated destructuring', 'export const {id}: {id: <T>(value: T) => T} = {id: x => x};\n'],
    ['a type after as', 'export const factories = {} as { create: <T>(value: T) => T }; '],
    ['a later declarator', 'export const a = 1, factory: <T>(value: T) => T = value => value; '],
    ['a quoted member name', "export interface Factory { 'create': <T>(value: T) => T }; "],
    [
      'type arguments on a call',
      'const identity = <T,>(value: T) => value\nexport const all = identity<<T>(x: T) => T>(x => x)\n'
    ]
  ])('leave an import after %s to the scan', (_, head) => {
    const root = pair({
      ...core,
      'packages/app/src/a.ts': 'export const a = 1\n',
      'packages/app/src/view.tsx': `${head}export const load = () => import('@a/core')\n`
    })

    expect(both(root)).toEqual(same([['@a/core', ['@a/core']]]))
  })
})

describe('JSX after a type alias or a value named type in a .tsx file', () => {
  it.each([
    ['a value named type', "const type = 'button'\nexport const kind = type\n"],
    ['an object type', 'type Props = {}\n']
  ])('is still JSX after %s, whose text is no import', (_, head) => {
    const root = pair({
      'packages/core/package.json': { name: '@a/core', type: 'module', exports: TYPED_EXPORT },
      'packages/app/src/a.ts': 'export const a = 1\n',
      'packages/app/src/view.tsx': `${head}export const view = <div>require('@a/core')</div>\n`
    })

    expect(both(root)).toEqual(same([]))
  })
})

describe('JSX after export default in a .tsx file', () => {
  it('is JSX, whose text is no import', () => {
    const root = pair({
      'packages/core/package.json': { name: '@a/core', type: 'module', exports: TYPED_EXPORT },
      'packages/app/src/a.ts': 'export const a = 1\n',
      'packages/app/src/view.tsx': "export default <pre>import('@a/core')</pre>\n"
    })

    expect(both(root)).toEqual(same([]))
  })
})

describe('the typesVersions of a folder a relative import names', () => {
  it('apply for the installed TypeScript version, not an assumed one', () => {
    const ignored = makeIgnore(['**/lib/**'])
    const root = pair({
      'packages/core/package.json': { name: '@a/core', exports: TYPED_EXPORT },
      // A CommonJS consumer, where TypeScript resolves a folder import.
      'packages/app/package.json': { name: 'app', dependencies: { '@a/core': 'workspace:*' } },
      'packages/app/src/a.ts': "export { x } from '../lib'\n",
      'packages/app/lib/package.json': {
        types: 'index.d.ts',
        typesVersions: { '>=7': { '*': ['v7/*'] }, '*': { '*': ['v6/*'] } }
      },
      'packages/app/lib/v6/index.d.ts': "export { x } from '@a/core'\n",
      'packages/app/lib/v7/index.d.ts': 'export declare const x: number\n'
    })

    // TypeScript 6.0.3 installed: both readings take the range for 6, which reaches the unbuilt package.
    linkTypescript(root)

    const scan = (typescript: null | undefined) =>
      summary(unbuiltWorkspacePackages(root, PACKAGES, typescript, undefined, { ignored }))

    expect({ fallback: scan(null), typescript: scan(undefined) }).toEqual(same([['@a/core', ['@a/core']]]))
  })
})

describe('a division by a postfix operator', () => {
  it('leaves an import later on its line to the scan, after ++ or a non-null assertion', () => {
    const root = pair({
      'packages/core/package.json': { name: '@a/core', type: 'module', exports: TYPED_EXPORT },
      'packages/app/src/a.ts':
        "let count = 4\nexport const half = count++ / 2; export const core = import('@a/core')\n" +
        "const value: number | undefined = 4\nexport const third = value! / 3; export const again = import('@a/core')\n"
    })

    expect(reachedBoth(root, ['packages/app/src/a.ts'])).toEqual({ fallback: ['@a/core'], typescript: ['@a/core'] })
  })
})
