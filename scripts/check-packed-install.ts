// Packs @santi020k/pawl, installs the tarball into an empty project and runs the CLI and the
// library entry, the way a consumer would.
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const work = mkdtempSync(join(tmpdir(), 'pawl-packed-'))
const run = (command: string, args: string[], cwd: string): string =>
  execFileSync(command, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim()

/** Run the candidate on files written by a published CLI, updating the exact Biome peer alongside Pawl. */
const checkUpgrade = (tarball: string, previous: string, engine: string, formatter: string): void => {
  const project = join(work, engine)
  mkdirSync(project)
  writeFileSync(
    join(project, 'package.json'),
    JSON.stringify({ name: 'upgrade-fixture', private: true, type: 'module' })
  )
  writeFileSync(join(project, 'index.js'), 'export const answer = 42\n')
  const install = (...specs: string[]): void => {
    run('npm', ['install', '--no-audit', '--no-fund', '--ignore-scripts', '--save-dev', ...specs], project)
  }
  install(`@santi020k/pawl@${previous}`)
  const cli = join(project, 'node_modules/@santi020k/pawl/dist/cli.js')
  run(
    'node',
    [
      cli,
      'init',
      '--engine',
      engine,
      '--formatter',
      formatter,
      '--yes',
      '--no-editor',
      '--no-baseline',
      '--no-install'
    ],
    project
  )
  install()
  if (run('node', [cli, '--version'], project) !== previous) throw new Error(`Expected published Pawl ${previous}`)
  // Establish a clean project with the published CLI before changing the installed Pawl.
  run('node', [cli, 'fix'], project)
  const check = [cli, 'check', '--ci', '--format', 'json']
  run('node', check, project)
  const file = join(project, engine === 'biome' ? 'biome.json' : '.oxlintrc.json')
  const original = readFileSync(file, 'utf8')
  if (engine === 'biome') {
    const manifest = JSON.parse(readFileSync(join(root, 'packages/pawl/package.json'), 'utf8')) as {
      peerDependencies: Record<string, string>
    }
    install('--save-exact', tarball, `@biomejs/biome@${manifest.peerDependencies['@biomejs/biome']}`)
  } else install(tarball)
  const lock = JSON.parse(readFileSync(join(project, 'package-lock.json'), 'utf8')) as {
    packages: Record<string, { resolved?: string }>
  }
  if (!lock.packages['node_modules/@santi020k/pawl']?.resolved?.startsWith('file:'))
    throw new Error('npm did not install Pawl from the candidate tarball')
  run('node', check, project)
  if (readFileSync(file, 'utf8') !== original) throw new Error(`Checking after an upgrade rewrote ${file}`)

  const config = JSON.parse(original) as Record<string, unknown>
  if (engine === 'biome') config.linter = { enabled: false }
  else config.rules = {}
  writeFileSync(file, JSON.stringify(config))
  const edited = spawnSync(process.execPath, check, { cwd: project, encoding: 'utf8' })
  if (edited.status !== 2 || !edited.stdout.includes(`${engine}-config-stale`))
    throw new Error(`Expected CI to diagnose the edited ${file}: ${edited.stdout} ${edited.stderr}`)
}

/** Exercise the published Basic config and the packed candidate together, then remove Basic. */
const checkBasicMigration = (tarball: string): void => {
  const project = join(work, 'basic')
  mkdirSync(project)
  const file = join(project, 'index.ts')
  const clean = 'export const answer = 42\n'
  writeFileSync(
    join(project, 'package.json'),
    JSON.stringify({ name: 'basic-consumer', private: true, type: 'module' })
  )
  writeFileSync(
    join(project, 'eslint.config.js'),
    "import { defineConfig } from '@santi020k/eslint-config-basic'\nexport default defineConfig()\n"
  )
  // Install the lean Basic consumer without pulling in the optional framework integrations.
  writeFileSync(join(project, '.npmrc'), 'legacy-peer-deps=true\n')
  writeFileSync(join(project, 'sample.js'), clean)
  const basic = '@santi020k/eslint-config-basic'
  run(
    'npm',
    ['install', '--no-audit', '--no-fund', '--save-dev', tarball, `${basic}@3.7.0`, 'eslint@10', 'typescript@5'],
    project
  )
  const cli = join(project, 'node_modules/@santi020k/pawl/dist/cli.js')
  // A JavaScript-only migration uses the ordered-scope path with a nested eslint-plugin-n rule.
  const preview = run('node', [cli, 'migrate', '--dry-run'], project)
  if (preview.includes('plugin requirement cannot run') || preview.includes('plugin requirements cannot run'))
    throw new Error(preview)

  // The Nuxt playground explicitly composes Vue and Nuxt through Basic.
  const nuxt = '@santi020k/eslint-config-nuxt'
  const vue = '@santi020k/eslint-config-vue'
  run('npm', ['install', '--save-dev', `${nuxt}@3.1.5`, `${vue}@3.1.5`, 'vue@3'], project)
  writeFileSync(
    join(project, 'eslint.config.js'),
    `import { defineConfig } from '${basic}'
import nuxt from '${nuxt}'
import vue from '${vue}'
export default defineConfig({ frameworks: { nuxt, vue }, runtime: 'universal' })
`
  )
  mkdirSync(join(project, 'src'))
  const component = join(project, 'src/App.vue')
  const template =
    '<script setup lang="ts">\nconst title = "Hello"\n</script>\n<template><h1>{{ title }}</h1></template>\n'
  writeFileSync(component, template)
  writeFileSync(
    join(project, 'tsconfig.json'),
    JSON.stringify({ compilerOptions: { strict: true }, include: ['*.ts', 'src/**/*.vue'] })
  )
  writeFileSync(file, clean)
  run('node', [join(project, 'node_modules/eslint/bin/eslint.js'), 'index.ts'], project)
  run('node', [cli, 'migrate', '--yes', '--no-editor'], project)
  run('npm', ['uninstall', '--no-audit', '--no-fund', basic, nuxt, vue], project)
  run('npm', ['ci', '--no-audit', '--no-fund'], project)
  const check = [cli, 'check', '--ci', '--format', 'agent']
  run('node', check, project)
  writeFileSync(file, `${clean}alert(answer)\n`)
  writeFileSync(component, template.replace('"Hello"', 'process.client ? "Client" : "Server"'))
  const failed = spawnSync(process.execPath, check, { cwd: project, encoding: 'utf8' })
  if (failed.status !== 1 || !/no-?alert/i.test(failed.stdout) || !failed.stdout.includes('index.ts'))
    throw new Error(`Expected a new no-alert finding: ${failed.stdout} ${failed.stderr}`)
  if (!failed.stdout.includes('nuxt/prefer-import-meta') || !failed.stdout.includes('src/App.vue'))
    throw new Error(`Expected a Nuxt component diagnostic: ${failed.stdout} ${failed.stderr}`)
  writeFileSync(file, clean)
  writeFileSync(component, template)
  run('node', check, project)
}

try {
  run('pnpm', ['--filter', '@santi020k/pawl', 'pack', '--pack-destination', work], root)
  const tarball = readdirSync(work).find(name => name.endsWith('.tgz'))
  if (!tarball) throw new Error('pnpm pack did not produce a tarball')

  const project = join(work, 'consumer')
  mkdirSync(project)
  writeFileSync(
    join(project, 'package.json'),
    `${JSON.stringify({ name: 'consumer', private: true, type: 'module' })}\n`
  )
  run('npm', ['install', '--no-audit', '--no-fund', '--ignore-scripts', join(work, tarball)], project)

  const { version } = JSON.parse(readFileSync(join(root, 'packages/pawl/package.json'), 'utf8')) as { version: string }
  const cliVersion = run(join(project, 'node_modules/.bin/pawl'), ['--version'], project)
  if (cliVersion !== version) throw new Error(`Expected pawl ${version}, the packed CLI printed ${cliVersion}`)

  run(
    'node',
    [
      '--input-type=module',
      '-e',
      "const pawl = await import('@santi020k/pawl'); const internal = await import('@santi020k/pawl/internal'); if (typeof pawl.definePolicy !== 'function' || typeof internal.planInit !== 'function') process.exit(1)"
    ],
    project
  )
  // Compile against the declarations npm installed, outside the workspace's TypeScript config.
  writeFileSync(
    join(project, 'consumer.mts'),
    `import { check, definePolicy, eslintPlanFor, mergeLayers } from '@santi020k/pawl'
import type { CheckProgress, EslintIntegrationOptions, PolicyLayer } from '@santi020k/pawl'
import accessibility from '@santi020k/pawl/policies/accessibility'

const layers: PolicyLayer[] = [{ source: 'consumer', input: definePolicy(accessibility) }]
const integration: EslintIntegrationOptions = { pluginRoots: ['.'], plugins: {} }
export const lint = () => eslintPlanFor('.', mergeLayers(layers), integration)
export const inspect = (progress: (event: CheckProgress) => void) => check({ root: '.', progress })
`
  )
  run(
    process.execPath,
    [
      join(root, 'node_modules/typescript/bin/tsc'),
      '--strict',
      '--noEmit',
      '--module',
      'NodeNext',
      '--target',
      'ES2023',
      'consumer.mts'
    ],
    project
  )
  checkBasicMigration(join(work, tarball))
  process.stdout.write('Checked migration and clean reinstall after removing eslint-config-basic.\n')
  const releases: string[] = JSON.parse(run('npm', ['view', '@santi020k/pawl', 'versions', '--json'], root))
  const [stableVersion = version] = version.split('-')
  const previous = releases
    .filter(
      release => /^\d+\.\d+\.\d+$/.test(release) && release.localeCompare(stableVersion, 'en', { numeric: true }) <= 0
    )
    .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))[0]
  if (!previous) throw new Error(`No published stable version to check against ${version}`)
  checkUpgrade(join(work, tarball), previous, 'biome', 'biome')
  checkUpgrade(join(work, tarball), previous, 'oxlint', 'prettier')
  process.stdout.write(`Checked upgrades from ${previous} with Biome, Oxlint and Prettier.\n`)
  process.stdout.write(`The packed @santi020k/pawl ${version} installs and runs.\n`)
} finally {
  rmSync(work, { recursive: true, force: true })
}
