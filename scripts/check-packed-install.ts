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

/** Run the candidate on files written by a published CLI, keeping the installed engines and config. */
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
  install(tarball)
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
