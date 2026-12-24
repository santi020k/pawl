import { spawnSync } from 'node:child_process'
import { expect, it, describe as suite } from 'vitest'
import { mergeLayers } from '../src/policy/merge.ts'
import {
  allTechnologies,
  DETECTABLE,
  describe,
  detect,
  filePacks,
  importsNodeTest,
  needsEslint,
  packageTechnologies,
  technologies
} from '../src/project/detect.ts'
import { project } from './helpers.ts'

suite('detect', () => {
  it("does not take migrate's backup of the old ESLint config for an active one", () => {
    const backup = { 'eslint.config.before-pawl.js': 'export default []\n', 'package.json': { name: 'fixture' } }

    expect(detect(project(backup)).tools.eslint).toBeUndefined()
    expect(detect(project({ ...backup, 'eslint.config.js': 'export default []\n' })).tools.eslint).toBe(
      'eslint.config.js'
    )
  })

  it('reads a single-package TypeScript React project', () => {
    const root = project({
      'package.json': { dependencies: { react: '^19.0.0' }, devDependencies: { typescript: '^7.0.0' } },
      'package-lock.json': {},
      'eslint.config.js': 'export default []\n',
      '.prettierrc': '{}\n'
    })
    const detection = detect(root)

    expect(detection).toMatchObject({
      packageManager: 'npm',
      typescript: true,
      frameworks: ['react'],
      tools: { eslint: 'eslint.config.js', prettier: '.prettierrc' },
      workspace: { tool: undefined, packages: [], frameworks: {}, dependencies: {} },
      languages: [],
      ignores: []
    })
    expect(technologies(detection)).toEqual(['react'])
    expect(packageTechnologies(detection)).toEqual({})
    expect(needsEslint(detection)).toBe(false)
    expect(describe(detection)).toBe('TypeScript, React, npm')
  })

  it('reads a Turborepo with pnpm workspaces and collects frameworks from every package', () => {
    const root = project({
      'package.json': { packageManager: 'pnpm@11.6.0' },
      'pnpm-workspace.yaml': "packages:\n  - 'apps/*'\n  - packages/*   # libraries\n\ncatalog:\n  react: ^19.0.0\n",
      'turbo.json': {},
      'biome.json': {},
      'apps/web/package.json': { dependencies: { vue: '^3.5.0' } },
      'apps/web/tsconfig.json': {},
      'packages/ui/package.json': { peerDependencies: { react: '^19.0.0' } },
      'packages/not-a-package/readme.md': ''
    })
    const detection = detect(root)

    expect(detection.packageManager).toBe('pnpm')
    expect(detection.workspace).toEqual({
      tool: 'turbo',
      packages: ['apps/web', 'packages/ui'],
      frameworks: { 'apps/web': ['vue'], 'packages/ui': ['react'] },
      dependencies: { 'apps/web': ['vue'], 'packages/ui': ['react'] }
    })
    expect(detection.rootDependencies).toEqual([])
    // Nothing but Turborepo is repo-wide here; each package brings its own technology.
    expect(technologies(detection)).toEqual(['turbo'])
    expect(packageTechnologies(detection)).toEqual({ 'apps/web': ['vue'], 'packages/ui': ['react'] })
    expect(allTechnologies(detection)).toEqual(['react', 'vue', 'turbo'])
    expect(detection.typescript).toBe(true)
    expect(detection.frameworks).toEqual(['react', 'vue'])
    expect(detection.tools).toEqual({ biome: 'biome.json' })
    expect(needsEslint(detection)).toBe(true)
    expect(describe(detection)).toBe('TypeScript, React, Vue, Turborepo with 2 packages, pnpm')
  })

  it('reads the pnpm workspace list in every form YAML allows', () => {
    const packages = {
      'package.json': { name: 'workspace', private: true },
      'apps/site/package.json': { dependencies: { astro: '^5.0.0' } },
      'packages/web/package.json': { dependencies: { react: '^19.0.0' } }
    }

    for (const yaml of [
      'packages:\n  - \'apps/*\'\n  - "packages/*"\n',
      // No indent, which is as valid, and what several formatters write.
      'packages:\n- apps/*\n- packages/*\n',
      '# The workspace.\npackages:\n  # Apps first.\n  - apps/*\n\n  - packages/* # libraries\ncatalog:\n  react: ^19.0.0\n',
      "packages: ['apps/*', packages/*]\n",
      'packages:\r\n  - apps/*\r\n  - packages/*\r\n',
      // A flow list over more lines.
      "packages: [\n  'apps/*',\n  packages/*, # libraries\n]\ncatalog:\n  react: ^19.0.0\n"
    ]) {
      const detection = detect(project({ ...packages, 'pnpm-workspace.yaml': yaml }))

      expect(detection.workspace.packages, yaml).toEqual(['apps/site', 'packages/web'])
      expect(detection.frameworks, yaml).toEqual(['react', 'astro'])
    }
  })

  it('expands a wildcard inside a name, a ** and a pattern that takes packages out', () => {
    const root = project({
      'package.json': {
        name: 'workspace',
        private: true,
        workspaces: ['plugins/plugin-*', './packages/**', 'tools/cli', '!packages/legacy', '!**/fixtures/**']
      },
      'plugins/plugin-a/package.json': {},
      'plugins/shared/package.json': {},
      'packages/core/package.json': {},
      'packages/ui/button/package.json': {},
      'packages/ui/node_modules/dep/package.json': {},
      'packages/legacy/package.json': {},
      'packages/core/fixtures/app/package.json': {},
      'tools/cli/package.json': {},
      'tools/other/package.json': {}
    })

    expect(detect(root).workspace.packages).toEqual([
      'packages/core',
      'packages/ui/button',
      'plugins/plugin-a',
      'tools/cli'
    ])
  })

  it('finds the packages pnpm finds, at any depth, with braces, classes and exclusions matched as pnpm matches them', () => {
    const folders = [
      'packages/a',
      'packages/test',
      'components/x',
      'components/x/test/fixture',
      'components/test',
      'apps/a',
      'apps/a/b/c/d',
      'apps/a/b/c/d/e/f',
      'apps/a/node_modules/dep',
      'apps/a/bower_components/old',
      'apps/.cache/p',
      'libs/one',
      'libs/two',
      'libs/three',
      'tools/z'
    ]
    const root = project({
      'package.json': { name: 'workspace', private: true },
      // pnpm's own example of an exclusion, braces, a class, and the root, which is never a package.
      'pnpm-workspace.yaml':
        'packages:\n  - packages/*\n  - components/**\n  - "!**/test/**"\n  - apps/**\n  - "{libs,tools}/*"\n  - "!libs/t[^w]*"\n  - .\n',
      ...Object.fromEntries(folders.map(folder => [`${folder}/package.json`, {}]))
    })

    // Checked against `pnpm ls -r` on the same tree.
    expect(detect(root).workspace.packages).toEqual([
      'apps/a',
      'apps/a/b/c/d',
      'apps/a/b/c/d/e/f',
      'components/x',
      'libs/one',
      'libs/two',
      'packages/a',
      'tools/z'
    ])
  })

  it('finds every config file name ESLint reads, flat and legacy', () => {
    expect(detect(project({ 'eslint.config.cts': 'export default []\n' })).tools.eslint).toBe('eslint.config.cts')
    expect(detect(project({ '.eslintrc.yaml': 'root: true\n' })).tools.eslint).toBe('.eslintrc.yaml')
    // A flat config wins over a legacy one, as it does in ESLint.
    expect(detect(project({ '.eslintrc': '{}', 'eslint.config.mjs': '' })).tools.eslint).toBe('eslint.config.mjs')
  })

  it('reads Nx and package.json workspaces', () => {
    const root = project({
      'package.json': { workspaces: { packages: ['libs/*'] } },
      'yarn.lock': '',
      'nx.json': {},
      'libs/core/package.json': {}
    })
    const detection = detect(root)

    expect(detection.packageManager).toBe('yarn')
    expect(detection.workspace).toEqual({
      tool: 'nx',
      packages: ['libs/core'],
      frameworks: { 'libs/core': [] },
      dependencies: { 'libs/core': [] }
    })
    expect(describe(detection)).toBe('JavaScript, Nx with 1 package, yarn')
  })

  it('copes with a folder that has no package.json', () => {
    const detection = detect(project())

    expect(detection.packageManager).toBeUndefined()
    expect(detection.frameworks).toEqual([])
    expect(detection.git).toBe(false)
  })

  it('recognises more frameworks, and Vite only when no framework runs it', () => {
    const detection = detect(
      project({
        'package.json': {
          dependencies: { hono: '1', lit: '1', '@nestjs/core': '1', preact: '1', vite: '1' },
          devDependencies: { '@react-router/dev': '1', '@tanstack/react-start': '1' }
        }
      })
    )

    expect(detection.frameworks).toEqual(['hono', 'lit', 'nest', 'preact', 'react-router', 'tanstack-start'])
    expect(describe(detection)).toBe('JavaScript, Hono, Lit, NestJS, Preact, React Router, TanStack Start, npm')
    expect(detect(project({ 'package.json': { devDependencies: { vite: '1', react: '1' } } })).frameworks).toEqual([
      'react',
      'vite'
    ])
    expect(detect(project({ 'package.json': { dependencies: { '@remix-run/react': '1' } } })).frameworks).toEqual([
      'react-router'
    ])
  })

  it('finds TypeScript from any of the usual tsconfig files', () => {
    for (const file of ['tsconfig.base.json', 'tsconfig.app.json', 'tsconfig.node.json']) {
      expect(detect(project({ 'package.json': {}, [file]: {} })).typescript, file).toBe(true)
    }

    expect(detect(project({ 'package.json': {}, 'tsconfig.eslint.json': {} })).typescript).toBe(false)
  })

  it('finds Astro from its components when no package declares it', () => {
    const files = detect(project({ 'package.json': {}, 'src/pages/index.astro': '---\n---\n' }))

    expect(files.frameworks).toEqual(['astro'])
    expect(technologies(files)).toEqual(['astro'])

    // In a monorepo whose docs app declares Astro, the components stay that package's.
    const monorepo = detect(
      project({
        'package.json': { workspaces: ['apps/*'] },
        'apps/docs/package.json': { dependencies: { astro: '5' } },
        'apps/docs/src/pages/index.astro': '---\n---\n'
      })
    )

    expect(monorepo.rootFrameworks).toEqual([])
    expect(packageTechnologies(monorepo)).toEqual({ 'apps/docs': ['astro'] })
  })

  it('looks at the files for formats a pack lints, and suggests those packs', () => {
    const detection = detect(
      project({
        'package.json': {},
        'README.md': '# hi\n',
        'pnpm-workspace.yaml': 'packages: []\n',
        '.github/workflows/ci.yml': 'on: push\n',
        '.vscode/settings.jsonc': '{}\n',
        'src/example.mdx': '<Widget />',
        'config/app.toml': 'a = 1\n',
        'src/schema/user.graphql': 'type User { id: ID }\n',
        'cspell.config.yaml': 'words: []\n',
        'node_modules/x/notes.mdx': '# skipped\n'
      })
    )

    expect(detection.formats).toEqual(['graphql', 'markdown', 'mdx', 'toml', 'yaml'])
    expect(detection.tools.cspell).toBe('cspell.config.yaml')
    expect(filePacks(detection)).toEqual(['mdx', 'markdown', 'yaml', 'toml', 'graphql', 'cspell'])
    expect(filePacks(detect(project({ 'package.json': { devDependencies: { jsdoc: '4' } } })))).toEqual(['jsdoc'])
  })

  it('works out where the code runs', () => {
    const runtimes = (files: Record<string, string | object>) => detect(project(files)).runtimes

    expect(runtimes({ 'package.json': {} })).toEqual(['node', 'browser'])
    expect(runtimes({ 'package.json': { dependencies: { react: '19' } } })).toEqual(['node', 'browser'])
    expect(runtimes({ 'package.json': { dependencies: { '@nestjs/core': '11' } } })).toEqual(['node'])
    expect(runtimes({ 'package.json': { devDependencies: { 'bun-types': '1' } } })).toEqual(['node', 'bun'])
    expect(runtimes({ 'package.json': {}, 'bunfig.toml': '' })).toEqual(['node', 'bun'])
    expect(runtimes({ 'deno.json': {} })).toEqual(['deno'])
    expect(runtimes({ 'package.json': {}, 'deno.jsonc': '{}' })).toEqual(['node', 'deno'])
    expect(runtimes({ 'package.json': {}, 'wrangler.toml': 'name = "x"\n' })).toEqual(['node', 'worker'])
    expect(runtimes({ 'package.json': { dependencies: { hono: '4', react: '19', wrangler: '4' } } })).toEqual([
      'node',
      'browser',
      'worker'
    ])
  })

  it('takes the runtimes the policy names, and can be turned off or told to leave a technology out', () => {
    const root = project({
      'package.json': { dependencies: { react: '19', tailwindcss: '4' } },
      'turbo.json': {},
      'README.md': '# hi\n'
    })
    const policy = (input: Parameters<typeof mergeLayers>[0][number]['input']) =>
      mergeLayers([{ source: 'repo', input }])

    expect(detect(root, policy({ runtime: 'bun' })).runtimes).toEqual(['bun'])
    expect(detect(root, policy({ runtime: ['node', 'worker'] })).runtimes).toEqual(['node', 'worker'])

    const off = detect(root, policy({ detect: false }))

    expect(off.frameworks).toEqual([])
    expect(off.formats).toEqual([])
    expect(off.runtimes).toEqual(['node', 'browser'])
    expect(allTechnologies(off)).toEqual([])
    expect(off.excluded).toEqual(DETECTABLE)
    // The dependencies stay: packs and guards follow what the project installs.
    expect(off.dependencies).toEqual(['react', 'tailwindcss'])

    const some = detect(root, policy({ detect: { exclude: ['tailwind', 'turbo'] } }))

    expect(some.frameworks).toEqual(['react'])
    expect(allTechnologies(some)).toEqual(['react'])
  })

  it('finds the test files that import node:test where another runner is installed', () => {
    const files = {
      'scripts/build.test.mjs': "import { test } from 'node:test'\n\ntest('x', () => {})\n",
      'scripts/multi.test.mjs': "import {\n  describe,\n  it\n} from 'node:test'\n",
      'scripts/api.spec.mjs': "import { it } from 'node:test'\n",
      'tools/__tests__/cjs.test.cjs': "const { test } = require('node:test')\n",
      'src/sum.test.ts': "import { test } from 'vitest'\n",
      // A Vitest suite that only mentions the module in a string is not a node:test suite.
      'src/linter.test.ts': "import { test } from 'vitest'\n\nconst source = \"import 'node:test'\"\n",
      // Not a test file by its path, so its import is not looked for.
      'src/runner.mjs': "import { run } from 'node:test'\n",
      'src/specimen.mjs': "import { run } from 'node:test'\n",
      'vendor/generated.test.mjs': "import { test } from 'node:test'\n"
    }
    const root = project({
      'package.json': { name: 'repo', devDependencies: { vitest: '^4.0.0' } },
      ...files
    })

    expect(detect(root, { ignore: ['vendor/**'] }).nodeTests).toEqual([
      'scripts/api.spec.mjs',
      'scripts/build.test.mjs',
      'scripts/multi.test.mjs',
      'tools/__tests__/cjs.test.cjs'
    ])
    // With no Vitest or Jest there is nothing to keep the files from, so the files are not read.
    expect(detect(project({ 'package.json': { name: 'repo' }, ...files })).nodeTests).toEqual([])
    expect(detect(root, { detect: { enabled: false, exclude: [] } }).nodeTests).toEqual([])
  })

  it('finds a node:test suite the .gitignore lists when the policy checks it, and only then', () => {
    const root = project({
      'package.json': { name: 'repo', devDependencies: { vitest: '^4.0.0' } },
      '.gitignore': 'scripts/ignored.test.js\n',
      'scripts/ignored.test.js': "import { test } from 'node:test'\n",
      'scripts/kept.test.js': "import { test } from 'node:test'\n"
    })
    const git = spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: root, encoding: 'utf8' })

    expect(git.status, git.stderr).toBe(0)
    expect(detect(root, { gitignore: false }).nodeTests).toEqual(['scripts/ignored.test.js', 'scripts/kept.test.js'])
    expect(detect(root).nodeTests).toEqual(['scripts/kept.test.js'])
  })

  it('does not take the JSX text of a .tsx or .jsx suite for an import of node:test', () => {
    const suite = "import { test } from 'vitest'\n\ntest('x', () => <pre>require('node:test')</pre>)\n"
    const root = project({
      'package.json': { name: 'repo', devDependencies: { vitest: '^4.0.0' } },
      'src/example.test.tsx': suite,
      'src/example.test.jsx': suite,
      'src/runner.test.tsx': "import { test } from 'node:test'\n\ntest('x', () => <pre>vitest</pre>)\n"
    })

    expect(importsNodeTest(suite, 'src/example.test.tsx')).toBe(false)
    expect(importsNodeTest(suite, 'src/example.test.jsx')).toBe(false)
    expect(detect(root).nodeTests).toEqual(['src/runner.test.tsx'])
  })

  it.each([
    ['LF', '\n'],
    ['CRLF', '\r\n'],
    ['CR', '\r'],
    ['U+2028', '\u2028'],
    ['U+2029', '\u2029']
  ])('finds an import of node:test after a line comment that ends at %s', (_, end) => {
    expect(importsNodeTest(`// the runner${end}import { test } from 'node:test'${end}`)).toBe(true)
    expect(importsNodeTest(`// import { test } from 'node:test'${end}export const x = 1${end}`)).toBe(false)
  })

  it.each([
    ["import { vi } from 'vitest'\nmock.require('node:test')\n"],
    ["import { vi } from 'vitest'\nmock?.require('node:test')\n"],
    ["import { vi } from 'vitest'\nloader.import('node:test')\n"]
  ])('does not take a method named require or import for an import of node:test: %s', suite => {
    expect(importsNodeTest(suite, 'example.test.ts')).toBe(false)
  })

  it('does not take a regular expression after the head of an if for an import of node:test', () => {
    expect(
      importsNodeTest("import {it} from 'vitest'; if (ready) /require('node:test')/.test(text)", 'example.test.ts')
    ).toBe(false)
    expect(importsNodeTest("if (ready) require('node:test')\n", 'example.test.ts')).toBe(true)
  })

  it('reads imports of node:test line by line, in linear time', () => {
    expect(importsNodeTest('import test from "node:test"')).toBe(true)
    expect(importsNodeTest("export { test } from 'node:test'")).toBe(true)
    expect(importsNodeTest("// import { test } from 'node:test'")).toBe(false)
    expect(importsNodeTest('expect(code).toContain("from \'node:test\'")')).toBe(false)
    expect(importsNodeTest("import { test } from 'node:testing'")).toBe(false)
    // A template literal holding a node:test file, as a fixture does, is no import of it.
    expect(
      importsNodeTest("import { test } from 'vitest'\nconst fixture = `\nimport { test } from 'node:test'\n`\n")
    ).toBe(false)
    expect(importsNodeTest("/*\nimport { test } from 'node:test'\n*/")).toBe(false)
    expect(importsNodeTest("const { test } = require('node:test')\n")).toBe(true)
    // A string that holds a node:test require, as a fixture does, is no require.
    expect(importsNodeTest('const fixture = "const { test } = require(\'node:test\')"\n')).toBe(false)
    expect(importsNodeTest("export { test } from 'node:test'\n")).toBe(true)
    expect(importsNodeTest("const runner = await import('node:test')\n")).toBe(true)
    expect(importsNodeTest("import 'node:test'\n")).toBe(true)
    // Comments between the keyword and the specifier change nothing.
    expect(importsNodeTest("import { test } from /* runner */ 'node:test'\n")).toBe(true)
    // A regular expression after return that names node:test is no require.
    expect(importsNodeTest("export const pattern = () => { return /require('node:test')/ }\n")).toBe(false)
    expect(importsNodeTest("const { test } = require(\n  // the runner\n  'node:test'\n)\n")).toBe(true)
    expect(importsNodeTest("import {\n  test\n} from 'node:test'\n")).toBe(true)

    const long = `import ${'{ a, '.repeat(200_000)}`
    const started = performance.now()

    expect(importsNodeTest(long)).toBe(false)
    expect(performance.now() - started).toBeLessThan(1000)
  })
})
