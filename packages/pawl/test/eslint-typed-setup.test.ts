import { spawnSync } from 'node:child_process'
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ESLint } from 'eslint'
import { describe, expect, it } from 'vitest'
import { check } from '../src/check/check.ts'
import { exitCode } from '../src/check/result.ts'
import {
  outsideTsconfig,
  outsideTsconfigSync,
  rootConfigFiles,
  splitDefaultProject
} from '../src/engines/eslint/default-project.ts'
import { eslint as eslintEngine } from '../src/engines/eslint/engine.ts'
import { crashingRuleWarnings } from '../src/engines/eslint/known-issues.ts'
import { eslintPlan, planNeedsTypes } from '../src/engines/eslint/plan.ts'
import { oxlint as oxlintEngine } from '../src/engines/oxlint/engine.ts'
import { mergeLayers } from '../src/index.ts'
import { loadPolicy } from '../src/policy/load.ts'
import { loadProject } from '../src/policy/project.ts'
import { detect } from '../src/project/detect.ts'
import { TOOLKIT_PACKAGE } from '../src/project/toolkit.ts'
import { canonicalPath, declaredTypes, importedBy, repoFile, unbuiltWorkspacePackages } from '../src/project/unbuilt.ts'
import { doctor } from '../src/report/doctor.ts'
import { planOxlintConfig } from '../src/setup/engine-configs.ts'
import { applyPlan } from '../src/setup/plan.ts'
import { isRecord } from '../src/utils/json.ts'
import { installedVersion } from '../src/utils/semver.ts'
import { pluginRoot } from './fixtures/eslint/plugins.ts'
import { link, linkTypescript, PACKAGE_ROOT, project, write } from './helpers.ts'

const CRASHING = '@typescript-eslint/no-unsafe-class-instance-assignment'
const FLOATING = 'export const later = Promise.resolve(1)\nPromise.resolve(2)\n'

const tsRules = (config: readonly Record<string, unknown>[]): Record<string, unknown> => {
  const block = config.find(entry => entry.name === 'pawl/typescript')
  const rules = block?.rules

  return typeof rules === 'object' && rules !== null ? { ...rules } : {}
}

const planFor = async (root: string, rules: Record<string, 'off' | 'warn' | 'error'> = {}) =>
  eslintPlan({
    root,
    policy: mergeLayers([{ source: 'repo', input: { rules } }]),
    biomeActive: false,
    typescript: true,
    pluginRoots: [pluginRoot]
  })

interface Linted {
  fatal: string[]
  rules: (string | null)[]
}

/**
 * Lint files with the plan's config in a process of its own. typescript-eslint keeps one project
 * service per process, made with the options of the first run, so each case needs a fresh one.
 */
const lintInChild = (root: string, files: readonly string[]): Record<string, Linted> => {
  const script = `
    import { eslintPlan, mergeLayers } from ${JSON.stringify(new URL('../src/index.ts', import.meta.url).href)};
    import { pluginRoot } from ${JSON.stringify(new URL('./fixtures/eslint/plugins.ts', import.meta.url).href)};
    import { ESLint } from ${JSON.stringify(new URL('../node_modules/eslint/lib/api.js', import.meta.url).href)};
    const [root, files] = [process.argv[1], JSON.parse(process.argv[2])];
    const policy = mergeLayers([{ source: 'repo', input: { rules: { '@typescript-eslint/no-floating-promises': 'error' } } }]);
    const plan = await eslintPlan({ root, policy, biomeActive: false, typescript: true, pluginRoots: [pluginRoot] });
    const runner = new ESLint({ cwd: root, overrideConfigFile: true, overrideConfig: plan.config });
    const reports = await runner.lintFiles(files);
    console.log(JSON.stringify(Object.fromEntries(reports.map(report => [
      // As pawl keeps every path: ESLint gives a Windows path with backslashes.
      report.filePath.slice(root.length + 1).replaceAll('\\\\', '/'),
      {
        fatal: report.messages.filter(message => message.fatal).map(message => message.message),
        rules: report.messages.map(message => message.ruleId)
      }
    ]))));
  `
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', script, root, JSON.stringify(files)], {
    cwd: root,
    encoding: 'utf8',
    timeout: 60_000
  })

  expect(result.status, result.stderr).toBe(0)

  return JSON.parse(result.stdout) as Record<string, Linted>
}

describe('the rule that overflows the stack in typescript-eslint 8.73 and later', () => {
  const tsProject = (): string =>
    project({
      'package.json': { name: 'crashing-rule', type: 'module' },
      'tsconfig.json': { compilerOptions: { strict: true, noEmit: true }, include: ['src'] },
      'src/index.ts': 'export const one = 1\n'
    })

  it('is off in the typescript pack', async () => {
    const plan = await planFor(tsProject())

    expect(plan.activePacks).toContain('typescript')
    expect(tsRules(plan.config)[CRASHING]).toBe('off')
    // The rest of strictTypeChecked is still on.
    expect(tsRules(plan.config)['@typescript-eslint/no-unsafe-assignment']).toBe('error')
  })

  it('runs when the policy turns it on', async () => {
    const plan = await planFor(tsProject(), { [CRASHING]: 'error' })

    expect(tsRules(plan.config)[CRASHING]).toBe('error')
  })

  it.each([
    ['8.74.0', true],
    ['8.73.0', true],
    ['8.72.1', false]
  ])('is a doctor warning with typescript-eslint %s when it is on: %s', (version, warned) => {
    const root = project({
      'node_modules/typescript-eslint/package.json': { name: 'typescript-eslint', version }
    })

    const warnings = crashingRuleWarnings(root, new Set([CRASHING]))

    expect(warnings).toHaveLength(warned ? 1 : 0)
    if (warned) expect(warnings[0]).toContain(`pin typescript-eslint to 8.72.1`)
  })

  it('checks the toolkit version unless the project has its own typescript-eslint', () => {
    const root = project({
      [`node_modules/${TOOLKIT_PACKAGE}/package.json`]: { name: TOOLKIT_PACKAGE },
      [`node_modules/${TOOLKIT_PACKAGE}/node_modules/typescript-eslint/package.json`]: {
        name: 'typescript-eslint',
        version: '8.76.0'
      }
    })

    expect(crashingRuleWarnings(root, new Set([CRASHING]))[0]).toContain('typescript-eslint 8.76.0')
    write(root, { 'node_modules/typescript-eslint/package.json': { name: 'typescript-eslint', version: '8.72.1' } })
    expect(crashingRuleWarnings(root, new Set([CRASHING]))).toEqual([])
  })

  it('is no warning while it is off, or without typescript-eslint', () => {
    const root = project({
      'node_modules/typescript-eslint/package.json': { name: 'typescript-eslint', version: '8.74.0' }
    })

    expect(crashingRuleWarnings(root, new Set(['@typescript-eslint/no-unsafe-assignment']))).toEqual([])
    expect(crashingRuleWarnings(project(), new Set([CRASHING]))).toEqual([])
  })

  it('is a warning the doctor lists, without failing, when the policy turns it on', async () => {
    const root = project({
      'package.json': { name: 'crashing-doctor', private: true, type: 'module' },
      'tsconfig.json': { compilerOptions: { strict: true, noEmit: true }, include: ['src'] },
      'pawl.config.json': { engine: 'eslint', rules: { [CRASHING]: 'error' } },
      'src/index.ts': 'export const one = 1\n'
    })

    link(root, { eslint: true })
    linkTypescript(root)

    const report = await doctor(root)

    expect(
      report.limitations.some(line =>
        line.startsWith(`${CRASHING} is on, and in typescript-eslint ${installedVersion(root, 'typescript-eslint')}`)
      )
    ).toBe(true)
    // A warning, not a problem: the doctor does not fail for it.
    expect(report.problems.some(line => line.includes(CRASHING))).toBe(false)

    write(root, { 'pawl.config.json': { engine: 'eslint' } })

    expect((await doctor(root)).limitations.some(line => line.includes(CRASHING))).toBe(false)
  }, 60_000)
})

describe('the type entry points of a workspace package', () => {
  it('are its types, typings and the types conditions of its exports', () => {
    expect(
      declaredTypes({
        types: './dist/index.d.ts',
        typings: 'dist/index.d.ts',
        exports: {
          '.': { types: { import: './dist/index.d.mts', require: './dist/index.d.cts' }, import: './dist/index.js' },
          './ui': [{ 'types@>=5.0': './dist/ui.d.ts' }, './dist/ui.js'],
          './legacy': './dist/legacy.d.ts',
          './features/*': { types: './dist/features/*.d.ts' },
          './package.json': './package.json'
        }
      })
    ).toEqual(['dist/index.d.ts', 'dist/index.d.mts', 'dist/index.d.cts', 'dist/ui.d.ts', 'dist/legacy.d.ts'])
  })

  it('are none for a package that declares none, or no manifest', () => {
    expect(declaredTypes({ main: './dist/index.js' })).toEqual([])
    expect(declaredTypes(undefined)).toEqual([])
    expect(declaredTypes({ exports: 'dist/index.js' })).toEqual([])
  })
})

/** Track every file in git, as a root-scope check lists the files git sees. */
const commitAll = (root: string): void => {
  for (const args of [
    ['init', '-q', '-b', 'main'],
    ['add', '-A']
  ]) {
    const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' })

    expect(result.status, result.stderr).toBe(0)
  }
}

/** The workspace packages the root's own scripts import, which it declares, as pnpm needs. */
const ROOT_DEPENDENCIES = { '@acme/core': 'workspace:*', '@acme/ui': 'workspace:*', '@acme/kit': 'workspace:*' }

/** A pnpm workspace where apps/web depends on two packages whose types are built to dist. */
const workspace = (extra: Record<string, string | object> = {}): string =>
  project({
    'package.json': { name: 'repo', private: true, type: 'module', dependencies: ROOT_DEPENDENCIES },
    'pnpm-workspace.yaml': 'packages:\n  - apps/*\n  - packages/*\n',
    'tsconfig.json': { compilerOptions: { strict: true, noEmit: true }, include: ['apps', 'packages'] },
    'pawl.config.json': { engine: 'eslint', formatter: 'biome' },
    // A config ESLint can load, so the check gets past formatter ownership to running ESLint.
    'eslint.config.js': 'export default []\n',
    'apps/web/package.json': {
      name: '@acme/web',
      private: true,
      dependencies: { '@acme/core': 'workspace:*', '@acme/ui': 'workspace:*', '@acme/source': 'workspace:*' }
    },
    // Each package it depends on is imported, so each one's entry point is read.
    'apps/web/src/index.ts':
      "import { core } from '@acme/core'\nimport { source } from '@acme/source'\nimport { ui } from '@acme/ui'\n\nexport const value = [core, source, ui]\n",
    'packages/core/package.json': { name: '@acme/core', types: './dist/index.d.ts', main: './dist/index.js' },
    'packages/core/src/index.ts': 'export const core = 1\n',
    'packages/ui/package.json': {
      name: '@acme/ui',
      exports: { '.': { types: './dist/index.d.ts', import: './dist/index.js' } }
    },
    'packages/ui/src/index.ts': 'export const ui = 1\n',
    // Types straight from the source need no build.
    'packages/source/package.json': { name: '@acme/source', types: './src/index.ts' },
    'packages/source/src/index.ts': 'export const source = 1\n',
    // Nothing depends on this one, so its missing types change nothing.
    'packages/unused/package.json': { name: '@acme/unused', types: './dist/index.d.ts' },
    ...extra
  })

describe('workspace packages whose types are not built', () => {
  it('are the ones another package depends on, with the files that are missing', () => {
    const root = workspace()

    expect(
      unbuiltWorkspacePackages(root, ['apps/web', 'packages/core', 'packages/ui', 'packages/source', 'packages/unused'])
    ).toEqual([
      { name: '@acme/core', dir: 'packages/core', missing: ['dist/index.d.ts'], specifiers: ['@acme/core'] },
      { name: '@acme/ui', dir: 'packages/ui', missing: ['dist/index.d.ts'], specifiers: ['@acme/ui'] }
    ])
  })

  it('are none once they are built', () => {
    const root = workspace({
      'packages/core/dist/index.d.ts': 'export declare const core: number\n',
      'packages/ui/dist/index.d.ts': 'export declare const ui: number\n'
    })

    expect(unbuiltWorkspacePackages(root, ['apps/web', 'packages/core', 'packages/ui', 'packages/source'])).toEqual([])
  })

  it('stop ESLint with one setup problem that names them, when its rules read types', async () => {
    const root = workspace()

    link(root, { eslint: true })
    linkTypescript(root)

    const state = eslintEngine.inspect(await loadProject(root))

    expect(state.runnable).toBe(false)
    expect(state.issues).toHaveLength(1)
    expect(state.issues[0]?.code).toBe('workspace-unbuilt')
    expect(state.issues[0]?.message).toContain(
      'Missing: @acme/core (packages/core: dist/index.d.ts; imports @acme/core), @acme/ui (packages/ui: dist/index.d.ts; imports @acme/ui).'
    )
    expect(state.issues[0]?.fix).toBe('Build these packages first (@acme/core, @acme/ui), then check again.')

    const result = await check({ root })

    expect(result.setup.filter(issue => issue.code === 'workspace-unbuilt')).toHaveLength(1)
    expect(result.commands.some(command => command.startsWith('eslint'))).toBe(false)
    expect(result.findings.filter(finding => finding.engine === 'eslint')).toEqual([])
    expect(exitCode(result)).toBe(2)

    const report = await doctor(root)

    expect(report.problems.some(line => line.startsWith('ESLint did not run: its type-aware rules need'))).toBe(true)
  }, 60_000)

  it('do not stop ESLint when its rules do not read types', async () => {
    // Biome lints and no pack that reads types is named, so ESLint has no type-aware rule to run.
    const root = workspace({ 'pawl.config.json': { engine: 'biome' } })

    link(root, { eslint: true })
    linkTypescript(root)

    expect(eslintEngine.inspect(await loadProject(root))).toEqual({ runnable: true, issues: [] })
  })

  it('stop ESLint when a dependency switches on a type-aware pack, as @stencil/core does Stencil', async () => {
    const stencil = (plugin: boolean): string => {
      const root = workspace({
        'package.json': {
          name: 'repo',
          private: true,
          type: 'module',
          dependencies: { ...ROOT_DEPENDENCIES, '@stencil/core': '^4.0.0' }
        },
        // Biome lints, and ESLint runs next to it for the packs, as the flat config asks.
        'pawl.config.json': {},
        ...(plugin
          ? { 'node_modules/@stencil/eslint-plugin/package.json': { name: '@stencil/eslint-plugin', version: '1.0.0' } }
          : {})
      })

      link(root, { eslint: true })
      linkTypescript(root)

      return root
    }
    const installed = await loadProject(stencil(true))

    expect(planNeedsTypes(installed)).toBe(true)
    expect(eslintEngine.inspect(installed).issues.map(issue => issue.code)).toEqual(['workspace-unbuilt'])

    // Without its plugin the pack is only suggested, so ESLint reads no types and nothing stops it.
    const missing = await loadProject(stencil(false))

    expect(planNeedsTypes(missing)).toBe(false)
    expect(eslintEngine.inspect(missing)).toEqual({ runnable: true, issues: [] })
  })

  it('do not stop ESLint without typescript-eslint, whose absence is its own problem', async () => {
    const root = workspace()

    link(root, { eslint: true })

    expect(eslintEngine.inspect(await loadProject(root))).toEqual({ runnable: true, issues: [] })
  })

  it('do not stop a root-scope check whose files import none of them', async () => {
    const root = workspace({
      'scripts/build.ts': "import { join } from 'node:path'\n\nexport const out = join('a', 'b')\n"
    })

    link(root, { eslint: true })
    linkTypescript(root)
    commitAll(root)

    const result = await check({ root, scope: 'root' })

    expect(result.setup.filter(issue => issue.code === 'workspace-unbuilt')).toEqual([])
  }, 60_000)

  it('still stop a root-scope check whose files import one of them', async () => {
    const root = workspace({
      'scripts/build.ts': "import { core } from '@acme/core/extra'\n\nexport const out = core\n"
    })

    link(root, { eslint: true })
    linkTypescript(root)
    commitAll(root)

    const result = await check({ root, scope: 'root' })

    expect(result.setup.filter(issue => issue.code === 'workspace-unbuilt')).toHaveLength(1)
    expect(exitCode(result)).toBe(2)
  }, 60_000)

  it('do not stop a check of named files or changed files that import none of them', async () => {
    const root = workspace()

    link(root, { eslint: true })
    linkTypescript(root)
    commitAll(root)

    const commit = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init'], {
      cwd: root,
      encoding: 'utf8'
    })

    expect(commit.status, commit.stderr).toBe(0)
    write(root, { 'packages/core/src/index.ts': 'export const core = 2\n' })

    for (const options of [{ files: ['packages/source/src/index.ts'] }, { changed: true }]) {
      const result = await check({ root, ...options })

      expect(
        result.setup.filter(issue => issue.code === 'workspace-unbuilt'),
        JSON.stringify(options)
      ).toEqual([])
    }
  }, 60_000)

  it('still stop a check of a named folder with a file that imports one of them', async () => {
    const root = workspace()

    link(root, { eslint: true })
    linkTypescript(root)
    commitAll(root)

    const result = await check({ root, files: ['apps/web'] })

    expect(result.setup.filter(issue => issue.code === 'workspace-unbuilt')).toHaveLength(1)
    expect(exitCode(result)).toBe(2)
  }, 60_000)

  describe('leave out a package TypeScript reads from its source', () => {
    const dirs = ['apps/web', 'packages/core', 'packages/ui', 'packages/source']
    const core = (exports: unknown, tsconfig: object = {}): string[] =>
      unbuiltWorkspacePackages(
        workspace({
          'tsconfig.json': { compilerOptions: { strict: true, ...tsconfig } },
          'packages/core/package.json': { name: '@acme/core', types: './dist/index.d.ts', exports }
        }),
        dirs
      ).map(entry => entry.name)

    it('through a custom condition the root tsconfig lists, before types', () => {
      const exports = { '.': { development: './src/index.ts', types: './dist/index.d.ts', import: './dist/index.js' } }

      expect(core(exports, { customConditions: ['development'] })).toEqual(['@acme/ui'])
      // TypeScript matches development only when the tsconfig asks for it.
      expect(core(exports)).toEqual(['@acme/core', '@acme/ui'])
    })

    it("through the conditions of each consumer's own tsconfig, under a root solution tsconfig", () => {
      const exports = { '.': { development: './src/index.ts', types: './dist/index.d.ts' } }
      const root = workspace({
        'tsconfig.json': { files: [], references: [{ path: './apps/web' }] },
        'apps/web/tsconfig.json': { extends: './tsconfig.base', compilerOptions: { strict: true } },
        'apps/web/tsconfig.base.json': { compilerOptions: { customConditions: ['development'] } },
        'packages/core/package.json': { name: '@acme/core', types: './dist/index.d.ts', exports }
      })

      expect(unbuiltWorkspacePackages(root, dirs).map(entry => entry.name)).toEqual(['@acme/ui'])

      // A second consumer whose tsconfig does not list the condition still needs the build.
      write(root, {
        'packages/ui/package.json': {
          name: '@acme/ui',
          types: './dist/index.d.ts',
          dependencies: { '@acme/core': 'workspace:*' }
        },
        'packages/ui/tsconfig.json': { compilerOptions: { strict: true } },
        'packages/ui/src/index.ts': "import { core } from '@acme/core'\n\nexport const ui = core\n"
      })

      expect(unbuiltWorkspacePackages(root, dirs).map(entry => entry.name)).toEqual(['@acme/core', '@acme/ui'])

      // Once that consumer lists it too, no consumer needs @acme/core built.
      write(root, { 'packages/ui/tsconfig.json': { compilerOptions: { customConditions: ['development'] } } })

      expect(unbuiltWorkspacePackages(root, dirs).map(entry => entry.name)).toEqual(['@acme/ui'])
    })

    describe('through the files a tsconfig extends', () => {
      const sourceFirst = { '.': { source: './src/index.ts', types: './dist/index.d.ts' } }
      const chained = (files: Record<string, string | object>): string[] =>
        unbuiltWorkspacePackages(
          workspace({
            'packages/core/package.json': { name: '@acme/core', types: './dist/index.d.ts', exports: sourceFirst },
            ...files
          }),
          dirs
        ).map(entry => entry.name)

      it('along a chain of relative paths', () => {
        expect(
          chained({
            'apps/web/tsconfig.json': { extends: '../../tsconfig.json' },
            'tsconfig.json': { extends: './tsconfig.base.json', compilerOptions: { strict: true } },
            'tsconfig.base.json': { compilerOptions: { customConditions: ['source'] } }
          })
        ).toEqual(['@acme/ui'])
      })

      it('in the order TypeScript applies them, the file itself last', () => {
        expect(
          chained({
            'apps/web/tsconfig.json': { extends: ['./a', './b'] },
            'apps/web/a.json': { compilerOptions: { customConditions: ['other'] } },
            'apps/web/b.json': { compilerOptions: { customConditions: ['source'] } }
          })
        ).toEqual(['@acme/ui'])
        expect(
          chained({
            'apps/web/tsconfig.json': { extends: './a', compilerOptions: { customConditions: ['other'] } },
            'apps/web/a.json': { compilerOptions: { customConditions: ['source'] } }
          })
        ).toEqual(['@acme/core', '@acme/ui'])
      })

      it('by package name, as a file or the tsconfig.json of the package', () => {
        const base = { compilerOptions: { customConditions: ['source'] } }

        expect(
          chained({
            'apps/web/tsconfig.json': { extends: '@acme/tsconfig/base.json' },
            'node_modules/@acme/tsconfig/package.json': { name: '@acme/tsconfig' },
            'node_modules/@acme/tsconfig/base.json': base
          })
        ).toEqual(['@acme/ui'])
        expect(
          chained({
            'apps/web/tsconfig.json': { extends: '@acme/tsconfig/base' },
            'node_modules/@acme/tsconfig/package.json': { name: '@acme/tsconfig' },
            'node_modules/@acme/tsconfig/base.json': base
          })
        ).toEqual(['@acme/ui'])
        expect(
          chained({
            'apps/web/tsconfig.json': { extends: '@acme/tsconfig' },
            'node_modules/@acme/tsconfig/package.json': { name: '@acme/tsconfig' },
            'node_modules/@acme/tsconfig/tsconfig.json': base
          })
        ).toEqual(['@acme/ui'])
      })

      it('skipping what cannot be found, and stopping at a cycle', () => {
        expect(chained({ 'apps/web/tsconfig.json': { extends: ['@acme/missing', './missing'] } })).toEqual([
          '@acme/core',
          '@acme/ui'
        ])
        expect(
          chained({
            'apps/web/tsconfig.json': { extends: './a.json' },
            'apps/web/a.json': { extends: './b.json' },
            'apps/web/b.json': { extends: './a.json', compilerOptions: { customConditions: ['source'] } }
          })
        ).toEqual(['@acme/ui'])
        expect(
          chained({
            'apps/web/tsconfig.json': { extends: './tsconfig.json', compilerOptions: { customConditions: ['source'] } }
          })
        ).toEqual(['@acme/ui'])
      })
    })

    it("through paths in a consumer's tsconfig, relative to that tsconfig", () => {
      const root = workspace({
        'apps/web/tsconfig.json': { compilerOptions: { paths: { '@acme/core': ['../../packages/core/src'] } } }
      })

      expect(unbuiltWorkspacePackages(root, dirs).map(entry => entry.name)).toEqual(['@acme/ui'])
    })

    it('through a tsconfig the root extends, one level', () => {
      const root = workspace({
        'tsconfig.base.json': { compilerOptions: { customConditions: ['source'] } },
        'tsconfig.json': { extends: './tsconfig.base.json', compilerOptions: { strict: true } },
        'packages/core/package.json': {
          name: '@acme/core',
          exports: { '.': { source: './src/index.ts', types: './dist/index.d.ts' } }
        }
      })

      expect(unbuiltWorkspacePackages(root, dirs).map(entry => entry.name)).toEqual(['@acme/ui'])
    })

    it('through a condition after types whose target is missing, as TypeScript moves on to it', () => {
      expect(
        core(
          { '.': { types: './dist/index.d.ts', development: './src/index.ts' } },
          { customConditions: ['development'] }
        )
      ).toEqual(['@acme/ui'])
    })

    it('through a default condition that points at source, in the mode of the consumer', () => {
      const node = { module: 'nodenext' }

      // Under Node resolution apps/web has no type, so it is CommonJS: require and default match, import does not.
      expect(core({ '.': { require: './src/index.ts', types: './dist/index.d.ts' } }, node)).toEqual(['@acme/ui'])
      expect(core({ '.': { default: './src/index.ts', types: './dist/index.d.ts' } }, node)).toEqual(['@acme/ui'])
      expect(core({ '.': { import: './src/index.ts', types: './dist/index.d.ts' } }, node)).toEqual([
        '@acme/core',
        '@acme/ui'
      ])
      // Under bundler resolution every import is ESM.
      expect(
        core(
          { '.': { import: './src/index.ts', types: './dist/index.d.ts' } },
          { module: 'preserve', moduleResolution: 'bundler' }
        )
      ).toEqual(['@acme/ui'])
      expect(core('./src/index.ts')).toEqual(['@acme/ui'])
    })

    it('only from the main export, not another subpath', () => {
      expect(
        core(
          { '.': { types: './dist/index.d.ts' }, './dev': { import: './src/index.ts' } },
          { customConditions: ['development'] }
        )
      ).toEqual(['@acme/core', '@acme/ui'])
    })

    it('not when the source a condition points at is missing', () => {
      expect(
        core({ '.': { source: './src/missing.ts', types: './dist/index.d.ts' } }, { customConditions: ['source'] })
      ).toEqual(['@acme/core', '@acme/ui'])
    })

    it('through tsconfig paths to source that exists, not to the build folder', () => {
      expect(
        core({ '.': { types: './dist/index.d.ts' } }, { paths: { '@acme/core': ['./packages/core/src'] } })
      ).toEqual(['@acme/ui'])
      expect(
        core({ '.': { types: './dist/index.d.ts' } }, { paths: { '@acme/core': ['./packages/core/src/index.ts'] } })
      ).toEqual(['@acme/ui'])
      // A path to the missing build, or to nothing, resolves nothing.
      expect(
        core({ '.': { types: './dist/index.d.ts' } }, { paths: { '@acme/core': ['./packages/core/dist/index'] } })
      ).toEqual(['@acme/core', '@acme/ui'])
      expect(
        core({ '.': { types: './dist/index.d.ts' } }, { paths: { '@acme/core': ['./packages/core/lib'] } })
      ).toEqual(['@acme/core', '@acme/ui'])
      // A name/* entry covers subpaths, not the package itself.
      expect(
        core({ '.': { types: './dist/index.d.ts' } }, { paths: { '@acme/core/*': ['./packages/core/src/*'] } })
      ).toEqual(['@acme/core', '@acme/ui'])
    })

    it("with a consumer's own paths, against the baseUrl it inherits or sets", () => {
      const target = { paths: { '@acme/core': ['packages/core/src/index.ts'] } }
      const names = (files: Record<string, string | object>): string[] =>
        unbuiltWorkspacePackages(workspace(files), dirs).map(entry => entry.name)

      // The root's baseUrl, resolved from the root, carries over to the paths of apps/web.
      expect(
        names({
          'tsconfig.json': { compilerOptions: { baseUrl: '.' } },
          'apps/web/tsconfig.json': { extends: '../../tsconfig.json', compilerOptions: target }
        })
      ).toEqual(['@acme/ui'])
      // Without a baseUrl, paths resolve from apps/web, where that target is not.
      expect(
        names({
          'tsconfig.json': { compilerOptions: { strict: true } },
          'apps/web/tsconfig.json': { extends: '../../tsconfig.json', compilerOptions: target }
        })
      ).toEqual(['@acme/core', '@acme/ui'])
      // A baseUrl the child sets itself wins, resolved from the child's folder.
      expect(
        names({
          'tsconfig.json': { compilerOptions: { baseUrl: './apps' } },
          'apps/web/tsconfig.json': {
            extends: '../../tsconfig.json',
            compilerOptions: { baseUrl: '../..', ...target }
          }
        })
      ).toEqual(['@acme/ui'])
      expect(
        names({
          'tsconfig.json': { compilerOptions: { baseUrl: '.' } },
          'apps/web/tsconfig.json': { extends: '../../tsconfig.json', compilerOptions: { baseUrl: '.', ...target } }
        })
      ).toEqual(['@acme/core', '@acme/ui'])
    })

    describe("as TypeScript itself resolves it, with pawl's own reading as the fallback", () => {
      const dirsHere = ['apps/web', 'packages/core', 'packages/ui', 'packages/source']
      // Both ways: the project's TypeScript, linked into the root, and pawl's reading without it.
      const both = (files: Record<string, string | object>): { typescript: string[]; fallback: string[] } => {
        const root = workspace(files)
        const fallback = unbuiltWorkspacePackages(root, dirsHere, null).map(entry => entry.name)

        linkTypescript(root)

        return { typescript: unbuiltWorkspacePackages(root, dirsHere).map(entry => entry.name), fallback }
      }

      it('through a wildcard paths pattern', () => {
        expect(
          both({
            'tsconfig.json': {
              compilerOptions: { baseUrl: '.', paths: { '@acme/*': ['./packages/*/src/index.ts'] } }
            }
          })
        ).toEqual({ typescript: [], fallback: [] })
      })

      it('the longest wildcard prefix winning', () => {
        expect(
          both({
            'tsconfig.json': {
              compilerOptions: {
                baseUrl: '.',
                paths: { '@acme/*': ['./packages/*/src/index.ts'], '@acme/c*': ['./nowhere/*'] }
              }
            }
          })
        ).toEqual({ typescript: ['@acme/core'], fallback: ['@acme/core'] })
      })

      it('through a paths target with a .js extension that stands for .ts', () => {
        expect(
          both({
            'apps/web/tsconfig.json': {
              compilerOptions: { paths: { '@acme/core': ['../../packages/core/src/index.js'] } }
            }
          })
        ).toEqual({ typescript: ['@acme/ui'], fallback: ['@acme/ui'] })
      })

      it('through the export conditions of a linked package, as TypeScript matches them', () => {
        const linked = (tsconfig: object): string[] => {
          const root = workspace({
            'tsconfig.json': { compilerOptions: { module: 'preserve', moduleResolution: 'bundler', ...tsconfig } },
            'packages/core/package.json': {
              name: '@acme/core',
              types: './dist/index.d.ts',
              exports: { '.': { development: './src/index.ts', types: './dist/index.d.ts' } }
            }
          })

          mkdirSync(join(root, 'apps/web/node_modules/@acme'), { recursive: true })
          symlinkSync(join(root, 'packages/core'), join(root, 'apps/web/node_modules/@acme/core'))
          linkTypescript(root)

          return unbuiltWorkspacePackages(root, dirsHere).map(entry => entry.name)
        }

        expect(linked({ customConditions: ['development'] })).toEqual(['@acme/ui'])
        expect(linked({})).toEqual(['@acme/core', '@acme/ui'])
      })
    })

    it('with paths relative to baseUrl', () => {
      expect(
        core({ '.': { types: './dist/index.d.ts' } }, { baseUrl: './packages', paths: { '@acme/core': ['core/src'] } })
      ).toEqual(['@acme/ui'])
    })
  })

  it('stop Oxlint too when it runs type-aware rules with oxlint-tsgolint', async () => {
    const root = workspace({ 'pawl.config.json': { engine: 'oxlint' } })

    link(root, { tsgolint: true })

    // Without its config Oxlint cannot run, so nothing looks for unbuilt packages.
    expect(oxlintEngine.inspect(await loadProject(root)).issues.map(issue => issue.code)).toEqual([
      'oxlint-config-missing'
    ])

    const action = planOxlintConfig(root, await loadPolicy(root), detect(root))

    if (action) applyPlan({ actions: [action] })

    const state = oxlintEngine.inspect(await loadProject(root))

    expect(state.runnable).toBe(false)
    expect(state.issues.find(issue => issue.code === 'workspace-unbuilt')?.message).toMatch(
      /^Oxlint did not run: its type-aware rules need the types of workspace packages/
    )

    // Without oxlint-tsgolint, Oxlint reads no types, so unbuilt packages do not stop it.
    const plain = workspace({ 'pawl.config.json': { engine: 'oxlint' } })

    link(plain)

    expect(
      oxlintEngine.inspect(await loadProject(plain)).issues.filter(issue => issue.code === 'workspace-unbuilt')
    ).toEqual([])
  })

  it('are imported by a file that names one in quotes, with or without a subpath', () => {
    const root = workspace({
      // A dependency of the root, which pawl places by name.
      'package.json': {
        name: 'repo',
        private: true,
        type: 'module',
        dependencies: { ...ROOT_DEPENDENCIES, '@acme/core-extra': '1.0.0' }
      },
      'scripts/a.ts': 'const ui = await import("@acme/ui")\n',
      'scripts/b.md': "import '@acme/core'\n",
      'scripts/c.ts': "// @acme/core-extra is another package\nimport '@acme/core-extra'\n"
    })
    const unbuilt = unbuiltWorkspacePackages(root, ['apps/web', 'packages/core', 'packages/ui'])

    expect(
      importedBy(root, ['scripts/a.ts', 'scripts/b.md', 'scripts/c.ts', 'scripts/gone.ts'], unbuilt).map(
        entry => entry.name
      )
    ).toEqual(['@acme/ui'])
  })

  it('are imported through relative modules, followed from file to file', () => {
    const root = workspace({
      'scripts/entry.ts': "import { helper } from './lib/helper.js'\n\nexport const value = helper\n",
      'scripts/lib/helper.ts': "export { helper } from '../deep'\n",
      'scripts/deep/index.ts': "import { core } from '@acme/core'\n\nexport const helper = core\n",
      'scripts/plain.ts': "import { join } from 'node:path'\nimport './missing.js'\n\nexport const out = join('a')\n"
    })
    const unbuilt = unbuiltWorkspacePackages(root, ['apps/web', 'packages/core', 'packages/ui'])

    expect(importedBy(root, ['scripts/entry.ts'], unbuilt).map(entry => entry.name)).toEqual(['@acme/core'])
    expect(importedBy(root, ['scripts/plain.ts'], unbuilt)).toEqual([])
  })

  describe('are reached through tsconfig paths aliases', () => {
    const dirsHere = ['apps/web', 'packages/core', 'packages/ui']
    const aliased = (files: Record<string, string | object>): string =>
      workspace({
        'tsconfig.json': { compilerOptions: { strict: true, paths: { '@/*': ['./src/*'] } } },
        'src/entry.ts': "import { helper } from '@/helper'\n\nexport const value = helper\n",
        ...files
      })

    it.each([
      ['TypeScript', true],
      ["pawl's own reading of paths", false]
    ])('found by %s', (_, withTypescript) => {
      const root = aliased({ 'src/helper.ts': "import { core } from '@acme/core'\n\nexport const helper = core\n" })

      if (withTypescript) linkTypescript(root)

      const unbuilt = unbuiltWorkspacePackages(root, dirsHere)
      const reached = importedBy(
        root,
        ['src/entry.ts'],
        unbuilt,
        dirsHere,
        undefined,
        withTypescript ? undefined : null
      ).map(entry => entry.name)

      expect(reached).toEqual(['@acme/core'])
    })

    it.each([
      ['TypeScript', true],
      ["pawl's own reading of paths", false]
    ])('not when the aliased file reaches none, found by %s', (_, withTypescript) => {
      const root = aliased({ 'src/helper.ts': "import { join } from 'node:path'\n\nexport const helper = join('a')\n" })

      if (withTypescript) linkTypescript(root)

      const unbuilt = unbuiltWorkspacePackages(root, dirsHere)

      expect(
        importedBy(root, ['src/entry.ts'], unbuilt, dirsHere, undefined, withTypescript ? undefined : null)
      ).toEqual([])
    })

    it('all reached when pawl cannot tell where a bare specifier leads, without TypeScript', () => {
      const root = aliased({
        'src/entry.ts': "import { thing } from 'unknown-package'\n\nexport const value = thing\n"
      })
      const unbuilt = unbuiltWorkspacePackages(root, dirsHere)

      expect(importedBy(root, ['src/entry.ts'], unbuilt, dirsHere, undefined, null)).toEqual(unbuilt)
    })

    it('blocking a narrowed check whose file reaches one through an alias', async () => {
      const root = aliased({ 'src/helper.ts': "import { core } from '@acme/core'\n\nexport const helper = core\n" })

      link(root, { eslint: true })
      linkTypescript(root)
      commitAll(root)

      const result = await check({ root, files: ['src/entry.ts'] })

      expect(result.setup.filter(issue => issue.code === 'workspace-unbuilt')).toHaveLength(1)
    }, 60_000)
  })

  describe('compare paths in one canonical form', () => {
    it('so a root spelled through a link still holds its files', () => {
      // The temporary folder is a link on macOS (/var to /private/var); a link made here works anywhere.
      const real = project({ 'src/a.ts': 'export const a = 1\n', 'node_modules/x/index.ts': '' })
      const linked = join(project(), 'linked-root')

      symlinkSync(real, linked, 'junction')

      expect(repoFile(canonicalPath(linked), join(real, 'src/a.ts'))).toBe('src/a.ts')
      expect(repoFile(canonicalPath(real), join(linked, 'src/a.ts'))).toBe('src/a.ts')
      expect(repoFile(canonicalPath(real), join(real, 'node_modules/x/index.ts'))).toBeUndefined()
      expect(repoFile(canonicalPath(real), project())).toBeUndefined()
      expect(repoFile(canonicalPath(real), real)).toBeUndefined()
    })

    it('with forward slashes and the path resolved when it does not exist', () => {
      const root = project()
      const missing = canonicalPath(join(root, 'missing', 'file.ts'))

      expect(missing.endsWith('/missing/file.ts')).toBe(true)
      expect(missing.includes('\\')).toBe(false)
    })
  })

  describe('are decided per imported entry point', () => {
    const dirsHere = ['apps/web', 'packages/core']
    const subpaths = {
      '.': { types: './dist/index.d.ts' },
      './extra': { types: './dist/extra.d.ts' }
    }
    // apps/web, an ESM package, imports what `source` says from @acme/core, which exports `exports`.
    const imports = (
      source: string,
      exports: unknown = subpaths,
      withTypescript = true,
      limits?: { files: number; bytes: number },
      web: Record<string, unknown> = { type: 'module' }
    ): string[] => {
      const root = workspace({
        'tsconfig.json': { compilerOptions: { strict: true, module: 'nodenext', moduleResolution: 'nodenext' } },
        'apps/web/package.json': {
          name: '@acme/web',
          private: true,
          dependencies: { '@acme/core': 'workspace:*' },
          ...web
        },
        'apps/web/src/index.ts': source,
        'packages/core/package.json': { name: '@acme/core', exports },
        'packages/core/dist/index.d.ts': 'export declare const core: number\n',
        'packages/core/src/extra.ts': 'export const extra = 1\n'
      })

      mkdirSync(join(root, 'apps/web/node_modules/@acme'), { recursive: true })
      symlinkSync(join(root, 'packages/core'), join(root, 'apps/web/node_modules/@acme/core'))
      if (withTypescript) linkTypescript(root)

      return unbuiltWorkspacePackages(root, dirsHere, withTypescript ? undefined : null, limits).map(
        entry => entry.name
      )
    }
    const ways = [
      ['TypeScript', true],
      ["pawl's own reading", false]
    ] as const

    it.each(ways)('an imported subpath whose declaration is missing needs the build, by %s', (_, withTypescript) => {
      expect(imports("import { extra } from '@acme/core/extra'\n", subpaths, withTypescript)).toEqual(['@acme/core'])
    })

    it.each(ways)('only the main entry imported, and built, needs nothing, by %s', (_, withTypescript) => {
      expect(imports("import { core } from '@acme/core'\n", subpaths, withTypescript)).toEqual([])
    })

    it.each(ways)('a wildcard export reads each subpath in the consumer mode, by %s', (_, withTypescript) => {
      const wildcard = { './*': { import: './src/*.ts', types: './dist/*.d.ts' } }
      const source = "import { extra } from '@acme/core/extra'\n"
      const sourced = (web: Record<string, unknown>): string[] =>
        imports(source, wildcard, withTypescript, undefined, web)

      // ESM matches import first, which leads to source/extra.ts; CommonJS falls to the missing .d.ts.
      expect(sourced({ type: 'module' })).toEqual([])
      expect(sourced({})).toEqual(['@acme/core'])
    })

    it('reads every subpath a package exports when there is too much to read', () => {
      const source = "import { core } from '@acme/core'\n"

      expect(imports(source, subpaths, false, { files: 0, bytes: 1_000_000 })).toEqual(['@acme/core'])
      expect(imports(source, subpaths, false, { files: 100, bytes: 0 })).toEqual(['@acme/core'])
      expect(imports(source, subpaths, false, { files: 100, bytes: 1_000_000 })).toEqual([])
    })

    it('reach a narrowed check only through an import that resolves to nothing', () => {
      const root = workspace({
        'apps/web/package.json': {
          name: '@acme/web',
          private: true,
          type: 'module',
          dependencies: { '@acme/core': 'workspace:*' }
        },
        'apps/web/src/index.ts': "import { extra } from '@acme/core/extra'\n",
        'apps/web/src/main.ts': "import { core } from '@acme/core'\n",
        'packages/core/package.json': { name: '@acme/core', exports: subpaths },
        'packages/core/dist/index.d.ts': 'export declare const core: number\n'
      })
      const unbuilt = unbuiltWorkspacePackages(root, dirsHere, null)

      expect(unbuilt.map(entry => entry.specifiers)).toEqual([['@acme/core/extra']])
      expect(importedBy(root, ['apps/web/src/main.ts'], unbuilt, dirsHere, undefined, null)).toEqual([])
      expect(
        importedBy(root, ['apps/web/src/index.ts'], unbuilt, dirsHere, undefined, null).map(entry => entry.name)
      ).toEqual(['@acme/core'])
    })
  })

  describe('are resolved in the mode TypeScript uses for the importing file', () => {
    const dirsHere = ['apps/web', 'packages/core', 'packages/ui']
    // import conditions lead to source; require conditions to a declaration file not built yet.
    const dual = { '.': { import: './src/index.ts', require: { types: './dist/index.d.cts' } } }
    const consumer = (
      web: Record<string, unknown>,
      module = 'nodenext',
      exports: unknown = dual,
      extra: Record<string, string | object> = {}
    ): string[] => {
      const root = workspace({
        'tsconfig.json': {
          compilerOptions: { strict: true, module, moduleResolution: module === 'preserve' ? 'bundler' : module }
        },
        'apps/web/package.json': {
          name: '@acme/web',
          private: true,
          dependencies: { '@acme/core': 'workspace:*' },
          ...web
        },
        'packages/core/package.json': { name: '@acme/core', exports },
        ...extra
      })

      mkdirSync(join(root, 'apps/web/node_modules/@acme'), { recursive: true })
      symlinkSync(join(root, 'packages/core'), join(root, 'apps/web/node_modules/@acme/core'))
      linkTypescript(root)

      return unbuiltWorkspacePackages(root, dirsHere).map(entry => entry.name)
    }

    it('import for an ESM consumer, which reads the source', () => {
      expect(consumer({ type: 'module' })).toEqual([])
    })

    describe('a dual package whose ESM declarations are built and CommonJS ones are not', () => {
      const built = {
        '.': { import: { types: './dist/index.d.mts' }, require: { types: './dist/index.d.cts' } }
      }
      const declarations = { 'packages/core/dist/index.d.mts': 'export declare const core: number\n' }

      it('needs no build for an ESM consumer, which finds its .d.mts', () => {
        expect(consumer({ type: 'module' }, 'nodenext', built, declarations)).toEqual([])
      })

      it('needs the build for a CommonJS consumer, whose .d.cts is missing', () => {
        expect(consumer({}, 'nodenext', built, declarations)).toEqual(['@acme/core'])
      })

      it.each([
        ['ESM', { type: 'module' }, []],
        ['CommonJS', {}, ['@acme/core']]
      ])("by pawl's own reading too, in the consumer's mode: %s", (_, web, expected) => {
        const root = workspace({
          'tsconfig.json': { compilerOptions: { strict: true, module: 'nodenext' } },
          'apps/web/package.json': {
            name: '@acme/web',
            private: true,
            dependencies: { '@acme/core': 'workspace:*' },
            ...web
          },
          'packages/core/package.json': { name: '@acme/core', exports: built },
          ...declarations
        })

        expect(
          unbuiltWorkspacePackages(root, ['apps/web', 'packages/core', 'packages/ui'], null).map(entry => entry.name)
        ).toEqual(expected)
      })
    })

    it('require for a CommonJS consumer, which needs the build', () => {
      expect(consumer({})).toEqual(['@acme/core'])
    })

    it('import under bundler resolution, whatever the package type', () => {
      expect(consumer({}, 'preserve')).toEqual([])
    })

    it('by the extension of a scanned file: .mts imports, .cts requires', () => {
      const root = workspace({
        'package.json': { name: 'repo', private: true, type: 'module', dependencies: ROOT_DEPENDENCIES },
        'tsconfig.json': { compilerOptions: { strict: true, module: 'nodenext', moduleResolution: 'nodenext' } },
        // A local package in the repo with a different entry for each mode.
        'lib/dual/package.json': {
          name: '@local/dual',
          exports: { '.': { import: './esm.ts', require: './cjs.ts' } }
        },
        'lib/dual/esm.ts': "import { core } from '@acme/core'\n\nexport const value = core\n",
        'lib/dual/cjs.ts': 'export const value = 1\n',
        'src/entry.mts': "import { value } from '@local/dual'\n\nexport const out = value\n",
        'src/entry.cts': "import { value } from '@local/dual'\n\nexport const out = value\n"
      })

      mkdirSync(join(root, 'node_modules/@local'), { recursive: true })
      symlinkSync(join(root, 'lib/dual'), join(root, 'node_modules/@local/dual'))
      linkTypescript(root)

      const unbuilt = unbuiltWorkspacePackages(root, dirsHere)

      expect(importedBy(root, ['src/entry.mts'], unbuilt, dirsHere).map(entry => entry.name)).toEqual(['@acme/core'])
      expect(importedBy(root, ['src/entry.cts'], unbuilt, dirsHere)).toEqual([])
    })
  })

  it('are reached through a built workspace package that depends on one', () => {
    const packages = ['apps/web', 'packages/core', 'packages/ui', 'packages/kit']
    const root = workspace({
      // Built, but its declarations re-export @acme/core, which is not.
      'packages/kit/package.json': {
        name: '@acme/kit',
        types: './dist/index.d.ts',
        dependencies: { '@acme/core': 'workspace:*' }
      },
      'packages/kit/dist/index.d.ts': "export * from '@acme/core'\n",
      'packages/kit/src/index.ts': "export * from '@acme/core'\n",
      'scripts/uses-kit.ts': "import { core } from '@acme/kit'\n\nexport const value = core\n"
    })
    const unbuilt = unbuiltWorkspacePackages(root, packages)

    expect(unbuilt.map(entry => entry.name)).toEqual(['@acme/core', '@acme/ui'])
    expect(importedBy(root, ['scripts/uses-kit.ts'], unbuilt, packages).map(entry => entry.name)).toEqual([
      '@acme/core'
    ])
  })

  it('all count as reached when the scan passes its limits', () => {
    const files = Object.fromEntries(
      Array.from({ length: 5 }, (_, index) => [`scripts/f${index}.ts`, `import './f${index + 1}.js'\n`])
    )
    const root = workspace(files)
    const unbuilt = unbuiltWorkspacePackages(root, ['apps/web', 'packages/core', 'packages/ui'])

    expect(importedBy(root, ['scripts/f0.ts'], unbuilt, [], { files: 3, bytes: 1_000_000 })).toEqual(unbuilt)
    expect(importedBy(root, ['scripts/f0.ts'], unbuilt, [], { files: 100, bytes: 30 })).toEqual(unbuilt)
    expect(importedBy(root, ['scripts/f0.ts'], unbuilt, [], { files: 100, bytes: 1_000_000 })).toEqual([])
  })

  it('stop a narrowed check whose file imports one through a relative module', async () => {
    const root = workspace({
      'scripts/entry.ts': "import { value } from './via'\n\nexport const out = value\n",
      'scripts/via.ts': "import { core } from '@acme/core'\n\nexport const value = core\n"
    })

    link(root, { eslint: true })
    linkTypescript(root)
    commitAll(root)

    const result = await check({ root, files: ['scripts/entry.ts'] })

    expect(result.setup.filter(issue => issue.code === 'workspace-unbuilt')).toHaveLength(1)
  }, 60_000)
})

describe('root config files that no tsconfig includes', () => {
  const CONFIGS = ['vitest.config.ts', 'playwright.config.mts', 'vite.config.cts']
  const VITEST_OUTSIDE = { outside: ['vitest.config.ts'], undecided: [] }

  const rootConfigs = (include: string[], configs: readonly string[] = CONFIGS): string =>
    project({
      'package.json': { name: 'root-configs', type: 'module' },
      'tsconfig.json': { compilerOptions: { strict: true, noEmit: true }, include },
      'src/index.ts': FLOATING,
      ...Object.fromEntries(configs.map(file => [file, FLOATING]))
    })

  it('are the TypeScript configs at the root, but not the ones pawl already lints without types', () => {
    const root = rootConfigs(['src'], [...CONFIGS, 'notes.ts', 'nested/vitest.config.ts'])

    write(root, { 'pawl.config.ts': '', 'eslint.config.ts': '', '.hidden.config.ts': '' })

    expect(rootConfigFiles(root)).toEqual(['playwright.config.mts', 'vite.config.cts', 'vitest.config.ts'])
  })

  it('leave out the files a tsconfig or a project it references includes', async () => {
    expect(await outsideTsconfig(rootConfigs(['src']), [pluginRoot])).toEqual({
      outside: ['playwright.config.mts', 'vite.config.cts', 'vitest.config.ts'],
      undecided: []
    })
    expect(await outsideTsconfig(rootConfigs(['src', '*.ts', '*.mts', '*.cts']), [pluginRoot])).toEqual({
      outside: [],
      undecided: []
    })

    const referenced = rootConfigs(['src'])

    write(referenced, {
      'tsconfig.json': { files: [], references: [{ path: './tsconfig.app.json' }, { path: './tsconfig.node.json' }] },
      'tsconfig.app.json': { compilerOptions: { composite: true }, include: ['src'] },
      'tsconfig.node.json': { compilerOptions: { composite: true }, include: ['vitest.config.ts'] }
    })

    expect(await outsideTsconfig(referenced, [pluginRoot])).toEqual({
      outside: ['playwright.config.mts', 'vite.config.cts'],
      undecided: []
    })
  })

  it('leave out a config a source the tsconfig includes imports, which is in its program', async () => {
    const root = rootConfigs(['src'], ['vite.config.ts', 'vitest.config.ts'])

    write(root, {
      'tsconfig.json': { compilerOptions: { strict: true, noEmit: true, module: 'preserve' }, include: ['src'] },
      'src/index.ts': "import config from '../vite.config'\n\nexport const value = config\n"
    })

    expect(await outsideTsconfig(root, [pluginRoot])).toEqual(VITEST_OUTSIDE)

    linkTypescript(root)

    expect(outsideTsconfigSync(root)).toEqual(VITEST_OUTSIDE)
  })

  it('leave out a config an installed package re-exports in its declarations', async () => {
    const wrapped = (files: Record<string, string | object>): string => {
      const root = rootConfigs(['src'], ['vite.config.ts', 'vitest.config.ts'])

      write(root, {
        'tsconfig.json': { compilerOptions: { strict: true, noEmit: true, module: 'preserve' }, include: ['src'] },
        'src/index.ts': "export * from 'wrapper'\n",
        'vite.config.ts': 'export const plugins: string[] = []\n',
        'node_modules/wrapper/package.json': { name: 'wrapper', version: '1.0.0', main: 'index.js' },
        ...files
      })

      return root
    }
    const declared = wrapped({
      'node_modules/wrapper/package.json': { name: 'wrapper', version: '1.0.0', types: 'index.d.ts' },
      'node_modules/wrapper/index.d.ts': "export * from '../../vite.config.js'\n"
    })

    expect(await outsideTsconfig(declared, [pluginRoot])).toEqual(VITEST_OUTSIDE)

    linkTypescript(declared)

    expect(outsideTsconfigSync(declared)).toEqual(VITEST_OUTSIDE)

    // TypeScript takes in no JavaScript from node_modules, so a re-export there reaches nothing.
    const untyped = wrapped({ 'node_modules/wrapper/index.js': "export * from '../../vite.config.js'\n" })

    expect(await outsideTsconfig(untyped, [pluginRoot])).toEqual({
      outside: ['vite.config.ts', 'vitest.config.ts'],
      undecided: []
    })

    // With allowJs and maxNodeModuleJsDepth 1, TypeScript takes in the package's JavaScript, one level deep.
    const allowJs = (maxNodeModuleJsDepth: number, files: Record<string, string | object>): string =>
      wrapped({
        'tsconfig.json': {
          compilerOptions: { strict: true, noEmit: true, module: 'preserve', allowJs: true, maxNodeModuleJsDepth },
          include: ['src']
        },
        ...files
      })
    const direct = { 'node_modules/wrapper/index.js': "export * from '../../vite.config.js'\n" }

    expect(await outsideTsconfig(allowJs(1, direct), [pluginRoot])).toEqual(VITEST_OUTSIDE)
    expect(await outsideTsconfig(allowJs(0, direct), [pluginRoot])).toEqual({
      outside: ['vite.config.ts', 'vitest.config.ts'],
      undecided: []
    })

    // A package the first one imports is two levels deep, past the limit, so its JavaScript is not taken in.
    const nested = allowJs(1, {
      'node_modules/wrapper/index.js': "export * from 'inner'\n",
      'node_modules/inner/package.json': { name: 'inner', version: '1.0.0', main: 'index.js' },
      'node_modules/inner/index.js': "export * from '../../vite.config.js'\n"
    })

    expect(await outsideTsconfig(nested, [pluginRoot])).toEqual({
      outside: ['vite.config.ts', 'vitest.config.ts'],
      undecided: []
    })

    write(nested, {
      'tsconfig.json': {
        compilerOptions: { strict: true, noEmit: true, module: 'preserve', allowJs: true, maxNodeModuleJsDepth: 2 },
        include: ['src']
      }
    })

    expect(await outsideTsconfig(nested, [pluginRoot])).toEqual(VITEST_OUTSIDE)
  })

  it('read allowJs as TypeScript does, where checkJs turns it on unless it is set to false', async () => {
    const withJs = (compilerOptions: Record<string, unknown>): string => {
      const root = rootConfigs(['src'], ['vite.config.ts', 'vitest.config.ts'])

      write(root, {
        'tsconfig.json': {
          compilerOptions: {
            strict: true,
            noEmit: true,
            module: 'preserve',
            maxNodeModuleJsDepth: 1,
            ...compilerOptions
          },
          include: ['src']
        },
        'src/index.ts': "export * from 'wrapper'\n",
        'node_modules/wrapper/package.json': { name: 'wrapper', version: '1.0.0', main: 'index.js' },
        'node_modules/wrapper/index.js': "export * from '../../vite.config.js'\n"
      })

      return root
    }
    const bothOutside = { outside: ['vite.config.ts', 'vitest.config.ts'], undecided: [] }

    expect(await outsideTsconfig(withJs({ checkJs: true }), [pluginRoot])).toEqual(VITEST_OUTSIDE)
    expect(await outsideTsconfig(withJs({ checkJs: true, allowJs: false }), [pluginRoot])).toEqual(bothOutside)
    expect(await outsideTsconfig(withJs({}), [pluginRoot])).toEqual(bothOutside)
  })

  it('follow JavaScript outside the repo that no package installs, past the installed JavaScript limit', async () => {
    const parent = project({
      'shared/bridge.js': "export * from '../repo/vite.config.js'\n",
      'repo/package.json': { name: 'root-configs', type: 'module' },
      'repo/src/index.ts': "export * from '../../shared/bridge.js'\n",
      'repo/vite.config.ts': 'export const plugins: string[] = []\n',
      'repo/vitest.config.ts': FLOATING
    })
    const root = join(parent, 'repo')
    const tsconfig = (allowJs: boolean) => ({
      'tsconfig.json': {
        compilerOptions: { strict: true, noEmit: true, module: 'preserve', allowJs },
        include: ['src']
      }
    })

    write(root, tsconfig(true))

    expect(await outsideTsconfig(root, [pluginRoot])).toEqual(VITEST_OUTSIDE)

    // Without allowJs TypeScript takes in no JavaScript, wherever it is.
    write(root, tsconfig(false))

    expect(await outsideTsconfig(root, [pluginRoot])).toEqual({
      outside: ['vite.config.ts', 'vitest.config.ts'],
      undecided: []
    })
  })

  it('follow a require() call only where TypeScript does: import = in any file, a plain call in JavaScript', async () => {
    const withIndex = (file: string, source: string): string => {
      const root = rootConfigs(['src'], ['vite.config.ts', 'vitest.config.ts'])

      write(root, {
        'tsconfig.json': {
          compilerOptions: { strict: true, noEmit: true, module: 'preserve', allowJs: true },
          include: ['src']
        },
        'src/index.ts': 'export {}\n',
        [file]: source
      })

      return root
    }
    const bothOutside = { outside: ['vite.config.ts', 'vitest.config.ts'], undecided: [] }

    // In a TypeScript file a plain require() is a function call, which adds nothing to the program.
    const plain = withIndex(
      'src/index.ts',
      "declare const require: (id: string) => unknown\nexport const value = require('../vite.config.js')\n"
    )

    expect(await outsideTsconfig(plain, [pluginRoot])).toEqual(bothOutside)
    expect(
      await outsideTsconfig(
        withIndex('src/index.cts', "const config = require('../vite.config.js')\nexport = config\n"),
        [pluginRoot]
      )
    ).toEqual(bothOutside)

    // An import = declaration adds it, even beside a plain call of the same specifier.
    expect(
      await outsideTsconfig(
        withIndex(
          'src/index.ts',
          "import config = require('../vite.config.js')\nrequire('../vite.config.js')\nexport const value = config\n"
        ),
        [pluginRoot]
      )
    ).toEqual(VITEST_OUTSIDE)

    // In a JavaScript root file, with allowJs, a plain require() adds it.
    expect(
      await outsideTsconfig(
        withIndex('src/main.js', "const config = require('../vite.config.js')\nmodule.exports = config\n"),
        [pluginRoot]
      )
    ).toEqual(VITEST_OUTSIDE)
  })

  it('are judged against a root jsconfig.json when there is no tsconfig.json, as tsserver picks', async () => {
    const withConfigs = (files: Record<string, object>): string =>
      project({
        'package.json': { name: 'root-configs', type: 'module' },
        'src/index.ts': FLOATING,
        'vite.config.ts': FLOATING,
        ...files
      })
    const projectService = async (root: string): Promise<unknown> => {
      const plan = await planFor(root, { '@typescript-eslint/no-floating-promises': 'error' })
      const block = plan.config.find(entry => entry.name === 'pawl/typescript')?.languageOptions

      return isRecord(block) && isRecord(block.parserOptions) ? block.parserOptions.projectService : undefined
    }
    const included = withConfigs({ 'jsconfig.json': { include: ['src', 'vite.config.ts'] } })

    expect(await outsideTsconfig(included, [pluginRoot])).toEqual({ outside: [], undecided: [] })
    expect(await projectService(included)).toBe(true)

    const left = withConfigs({ 'jsconfig.json': { include: ['src'] } })

    expect(await outsideTsconfig(left, [pluginRoot])).toEqual({ outside: ['vite.config.ts'], undecided: [] })
    expect(await projectService(left)).toEqual({ allowDefaultProject: ['vite.config.ts'] })

    // With both, tsserver takes the tsconfig.json, which leaves it out here.
    const both = withConfigs({
      'tsconfig.json': { include: ['src'] },
      'jsconfig.json': { include: ['src', 'vite.config.ts'] }
    })

    expect(await outsideTsconfig(both, [pluginRoot])).toEqual({ outside: ['vite.config.ts'], undecided: [] })
    expect(await projectService(both)).toEqual({ allowDefaultProject: ['vite.config.ts'] })
  })

  it('follow imports in the mode TypeScript uses, as a # import under an import condition', async () => {
    const root = rootConfigs(['src'], ['vite.config.ts', 'vitest.config.ts'])

    write(root, {
      'package.json': {
        name: 'root-configs',
        type: 'module',
        imports: { '#config': { import: './vite.config.ts', require: './missing.cjs' } }
      },
      'tsconfig.json': { compilerOptions: { strict: true, noEmit: true, module: 'nodenext' }, include: ['src'] },
      'src/index.ts': "import config from '#config'\n\nexport const value = config\n"
    })

    expect(await outsideTsconfig(root, [pluginRoot])).toEqual(VITEST_OUTSIDE)

    linkTypescript(root)

    expect(outsideTsconfigSync(root)).toEqual(VITEST_OUTSIDE)
  })

  it('leave out a config a type package the program loads by itself imports', async () => {
    const root = rootConfigs(['src'], ['vite.config.ts', 'vitest.config.ts'])

    write(root, {
      'tsconfig.json': {
        compilerOptions: { strict: true, noEmit: true, module: 'preserve', types: ['custom'], typeRoots: ['./types'] },
        include: ['src']
      },
      'types/custom/index.d.ts': "import config from '../../vite.config.js'\n\nexport type Config = typeof config\n"
    })

    expect(await outsideTsconfig(root, [pluginRoot])).toEqual(VITEST_OUTSIDE)

    linkTypescript(root)

    expect(outsideTsconfigSync(root)).toEqual(VITEST_OUTSIDE)
  })

  it('leave out a config a type package a reference directive reaches imports', async () => {
    const root = rootConfigs(['src'], ['vite.config.ts', 'vitest.config.ts'])

    write(root, {
      'tsconfig.json': {
        compilerOptions: { strict: true, noEmit: true, module: 'preserve', types: [], typeRoots: ['./types'] },
        include: ['src']
      },
      'src/index.ts': '/// <reference types="custom" />\nexport const value = 1\n',
      'types/custom/index.d.ts': "import config from '../../vite.config.js'\n\nexport type Config = typeof config\n"
    })

    expect(await outsideTsconfig(root, [pluginRoot])).toEqual(VITEST_OUTSIDE)

    linkTypescript(root)

    expect(outsideTsconfigSync(root)).toEqual(VITEST_OUTSIDE)
  })

  it('are none when TypeScript cannot be found to tell', async () => {
    expect(await outsideTsconfig(rootConfigs(['src']))).toEqual({ outside: [], undecided: [] })
  })

  it('uses the TypeScript 6 API from a plugin root when the project has TypeScript 7', async () => {
    const root = rootConfigs(['src'], ['vitest.config.ts'])
    mkdirSync(join(root, 'node_modules'))
    symlinkSync(join(PACKAGE_ROOT, 'node_modules/typescript'), join(root, 'node_modules/typescript'))

    expect(await outsideTsconfig(root, [pluginRoot])).toEqual(VITEST_OUTSIDE)
    expect(outsideTsconfigSync(root, [pluginRoot])).toEqual(VITEST_OUTSIDE)
  })

  it.each([
    ['outside the tsconfig', ['src']],
    ['inside the tsconfig', ['src', '*.ts', '*.mts', '*.cts']]
  ])(
    'parse %s, with type information',
    async (_, include) => {
      const root = rootConfigs(include)
      const plan = await planFor(root, { '@typescript-eslint/no-floating-promises': 'error' })
      const block = plan.config.find(entry => entry.name === 'pawl/typescript')

      expect(block?.languageOptions).toMatchObject({
        parserOptions: {
          projectService: include.length === 1 ? { allowDefaultProject: [...CONFIGS].sort() } : true,
          tsconfigRootDir: root
        }
      })

      const linted = lintInChild(root, [...CONFIGS, 'src/index.ts'])

      for (const file of [...CONFIGS, 'src/index.ts']) {
        expect(linted[file]?.fatal, file).toEqual([])
        // The type-aware rule runs in each of them.
        expect(linted[file]?.rules, file).toContain('@typescript-eslint/no-floating-promises')
      }
    },
    60_000
  )

  it('past the default project limit, are linted without type information', async () => {
    const configs = Array.from({ length: 10 }, (_, index) => `tool${index}.config.ts`)
    const root = rootConfigs(['src'], configs)

    write(root, Object.fromEntries(configs.map(file => [file, `${FLOATING}debugger\n`])))

    const plan = await planFor(root, { '@typescript-eslint/no-floating-promises': 'error' })
    const block = plan.config.find(entry => entry.name === 'pawl/typescript')
    const sorted = [...configs].sort()

    expect(block?.languageOptions).toMatchObject({
      parserOptions: { projectService: { allowDefaultProject: sorted.slice(0, 8) } }
    })

    const linted = lintInChild(root, configs)

    for (const file of configs) {
      expect(linted[file]?.fatal, file).toEqual([])
      expect(linted[file]?.rules.includes('@typescript-eslint/no-floating-promises'), file).toBe(
        sorted.slice(0, 8).includes(file)
      )
      // The rules that need no types still run in the files past the limit.
      expect(linted[file]?.rules, file).toContain('no-debugger')
    }
  }, 60_000)

  it('get a hint from the doctor', async () => {
    const root = rootConfigs(['src'])

    write(root, { 'pawl.config.json': { engine: 'eslint' } })
    link(root, { eslint: true })
    linkTypescript(root)

    const report = await doctor(root)

    expect(report.limitations).toContain(
      "playwright.config.mts, vite.config.cts, vitest.config.ts are in no tsconfig, so ESLint reads them with typescript-eslint's default project, which is slower. Add them to a tsconfig, such as a tsconfig.node.json the root tsconfig references."
    )
  }, 60_000)

  it('take the default project in order, past its limit or unplaced, leaving out what ESLint ignores', () => {
    const ignored = (file: string): boolean => file.startsWith('a')
    const outside = [...Array.from({ length: 8 }, (_, index) => `a${index}.config.ts`), 'vite.config.ts']

    expect(splitDefaultProject({ outside, undecided: [] }, ignored)).toEqual({
      allow: ['vite.config.ts'],
      untyped: [],
      undecided: []
    })
    // Nothing ignored: the files that sort first take every place, and the last one is linted untyped.
    expect(splitDefaultProject({ outside, undecided: [] }, () => false)).toEqual({
      allow: outside.slice(0, 8),
      untyped: ['vite.config.ts'],
      undecided: []
    })
    // A file pawl could not place never takes a place, and an ignored one is not reported at all.
    expect(
      splitDefaultProject({ outside: ['vite.config.ts'], undecided: ['a0.config.ts', 'vitest.config.ts'] }, ignored)
    ).toEqual({ allow: ['vite.config.ts'], untyped: [], undecided: ['vitest.config.ts'] })
    expect(splitDefaultProject({ outside: [], undecided: [] }, ignored)).toEqual({
      allow: [],
      untyped: [],
      undecided: []
    })
  })

  describe('that the policy ignores', () => {
    const IGNORED = Array.from({ length: 8 }, (_, index) => `a${index}.config.ts`)
    const configs = [...IGNORED, 'vite.config.ts']
    /** The blocks that name the file, as the one that lints it without type information does. */
    const naming = (config: readonly Record<string, unknown>[], file: string): unknown[] =>
      config.filter(block => JSON.stringify(block.files ?? []).includes(file)).map(block => block.name)
    const planWith = async (root: string, ignore: string[]) =>
      eslintPlan({
        root,
        policy: mergeLayers([
          { source: 'repo', input: { ignore, rules: { '@typescript-eslint/no-floating-promises': 'error' } } }
        ]),
        biomeActive: false,
        typescript: true,
        pluginRoots: [pluginRoot]
      })

    it('take none of the default project places', async () => {
      const root = rootConfigs(['src'], configs)
      const plan = await planWith(root, ['a*.config.ts'])

      expect(plan.config.find(entry => entry.name === 'pawl/typescript')?.languageOptions).toMatchObject({
        parserOptions: { projectService: { allowDefaultProject: ['vite.config.ts'] } }
      })
      expect(naming(plan.config, 'vite.config.ts')).toEqual([])
    }, 60_000)

    it('still take them when the policy does not ignore them, which pushes the checked config past the limit', async () => {
      const root = rootConfigs(['src'], configs)
      const plan = await planWith(root, [])

      expect(plan.config.find(entry => entry.name === 'pawl/typescript')?.languageOptions).toMatchObject({
        parserOptions: { projectService: { allowDefaultProject: IGNORED } }
      })
      expect(naming(plan.config, 'vite.config.ts')).not.toEqual([])
    }, 60_000)

    it('are left out of the doctor hints', async () => {
      const root = rootConfigs(['src'], configs)

      write(root, { 'pawl.config.json': { engine: 'eslint', ignore: ['a*.config.ts'] } })
      link(root, { eslint: true })
      linkTypescript(root)

      const report = await doctor(root)

      expect(report.limitations).toContain(
        "vite.config.ts is in no tsconfig, so ESLint reads it with typescript-eslint's default project, which is slower. Add it to a tsconfig, such as a tsconfig.node.json the root tsconfig references."
      )
      expect(report.limitations.filter(line => line.includes('a0.config.ts'))).toEqual([])
      expect(report.limitations.filter(line => line.includes('past the 8 files'))).toEqual([])
    }, 60_000)
  })

  it('count only the root files of a project with noResolve, which takes in no import', async () => {
    const root = rootConfigs(['src'], ['vite.config.ts', 'vitest.config.ts'])

    write(root, {
      'tsconfig.json': {
        compilerOptions: { strict: true, noEmit: true, module: 'preserve', noResolve: true },
        files: ['src/index.ts']
      },
      'src/index.ts':
        '/// <reference path="../vitest.config.ts" />\nimport config from \'../vite.config\'\n\nexport const value = config\n'
    })

    expect(await outsideTsconfig(root, [pluginRoot])).toEqual({
      outside: ['vite.config.ts', 'vitest.config.ts'],
      undecided: []
    })

    // Without noResolve the import and the reference take both configs into the program.
    write(root, {
      'tsconfig.json': { compilerOptions: { strict: true, noEmit: true, module: 'preserve' }, files: ['src/index.ts'] }
    })

    expect(await outsideTsconfig(root, [pluginRoot])).toEqual({ outside: [], undecided: [] })
  })

  it('are undecided when a project that may include them is past the reference depth pawl follows', async () => {
    /** A chain of `depth` referenced projects below the root tsconfig, the last including vitest.config.ts. */
    const chain = (depth: number): string => {
      const root = rootConfigs(['src'], ['vite.config.ts', 'vitest.config.ts'])
      const name = (level: number): string => (level === 0 ? 'tsconfig.json' : `tsconfig.${level}.json`)

      write(
        root,
        Object.fromEntries(
          Array.from({ length: depth + 1 }, (_, level) => [
            name(level),
            level === depth
              ? { compilerOptions: { composite: true }, include: ['vitest.config.ts'] }
              : { compilerOptions: { composite: true }, files: [], references: [{ path: `./${name(level + 1)}` }] }
          ])
        )
      )

      return root
    }

    expect(await outsideTsconfig(chain(3), [pluginRoot])).toEqual({ outside: ['vite.config.ts'], undecided: [] })
    expect(await outsideTsconfig(chain(9), [pluginRoot])).toEqual({
      outside: [],
      undecided: ['vite.config.ts', 'vitest.config.ts']
    })
  })

  describe('that a .gitignore negation re-includes and the policy ignores again', () => {
    const planWith = async (root: string, ignore: string[]) =>
      eslintPlan({
        root,
        policy: mergeLayers([
          { source: 'repo', input: { ignore, rules: { '@typescript-eslint/no-floating-promises': 'error' } } }
        ]),
        biomeActive: false,
        typescript: true,
        pluginRoots: [pluginRoot]
      })
    const placed = async (ignore: string[]) => {
      const root = rootConfigs(['src'], ['vite.config.ts', 'vitest.config.ts'])

      write(root, { '.gitignore': '*.config.ts\n!vite.config.ts\n' })

      const plan = await planWith(root, ignore)
      const runner = new ESLint({ cwd: root, overrideConfigFile: true, overrideConfig: plan.config })

      return {
        projectService: plan.config.find(entry => entry.name === 'pawl/typescript')?.languageOptions,
        eslintIgnores: await runner.isPathIgnored(join(root, 'vite.config.ts'))
      }
    }

    it('are placed as ESLint reads the emitted ignores: the latest pattern decides', async () => {
      const result = await placed(['*.config.ts'])

      expect(result.eslintIgnores).toBe(true)
      expect(result.projectService).toMatchObject({ parserOptions: { projectService: true } })
    }, 60_000)

    it('go to the default project when only the negation follows the ignore', async () => {
      const result = await placed([])

      expect(result.eslintIgnores).toBe(false)
      expect(result.projectService).toMatchObject({
        parserOptions: { projectService: { allowDefaultProject: ['vite.config.ts'] } }
      })
    }, 60_000)
  })

  describe('in a program too large to follow its imports', () => {
    /** More root files than the walk reads, with the first importing vite.config.ts. */
    const largeProgram = (): string => {
      const root = project({
        'package.json': { name: 'large-program', type: 'module' },
        'tsconfig.json': {
          compilerOptions: { strict: true, noEmit: true, module: 'preserve' },
          include: ['src', 'vitest.config.ts']
        },
        'vite.config.ts': FLOATING,
        'vitest.config.ts': FLOATING,
        'playwright.config.ts': FLOATING
      })

      mkdirSync(join(root, 'src'))
      writeFileSync(join(root, 'src/a.ts'), "import config from '../vite.config'\n\nexport const value = config\n")

      for (let index = 0; index < 20_001; index++) writeFileSync(join(root, `src/f${index}.ts`), '')

      return root
    }

    it('are not known to be outside it, so none goes to the default project', async () => {
      const root = largeProgram()

      // vitest.config.ts is a root file, so it is in the program; the walk never read src/a.ts.
      expect(await outsideTsconfig(root, [pluginRoot])).toEqual({
        outside: [],
        undecided: ['playwright.config.ts', 'vite.config.ts']
      })

      linkTypescript(root)

      expect(outsideTsconfigSync(root)).toEqual({ outside: [], undecided: ['playwright.config.ts', 'vite.config.ts'] })

      const plan = await planFor(root, { '@typescript-eslint/no-floating-promises': 'error' })

      expect(plan.config.find(entry => entry.name === 'pawl/typescript')?.languageOptions).toMatchObject({
        parserOptions: { projectService: true }
      })
      // ESLint lints them without type information, so typescript-eslint is never asked about them.
      expect(plan.config.some(block => JSON.stringify(block.files ?? []).includes('vite.config.ts'))).toBe(true)

      write(root, { 'pawl.config.json': { engine: 'eslint' } })
      link(root, { eslint: true })

      const report = await doctor(root)

      expect(report.limitations).toContain(
        "playwright.config.ts, vite.config.ts are in no tsconfig's include, and the program is too large for pawl to follow its imports to tell whether one takes them in, so ESLint lints them without type-aware rules. Add them to a tsconfig, such as a tsconfig.node.json the root tsconfig references."
      )
    }, 120_000)
  })
})
