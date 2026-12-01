import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { check } from '../src/check/check.ts'
import { checkScope, helpText } from '../src/cli/args.ts'
import { link, PACKAGE_ROOT, project, write } from './helpers.ts'

const git = (root: string, ...args: string[]): void => {
  const result = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: root })

  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${String(result.stderr)}`)
}

/**
 * A pnpm workspace with a finding at the root, in a package, and in a folder that has the
 * package's name as a prefix but is not one. Every file is tracked by git.
 */
const workspace = (manifest: object = {}): string => {
  const root = project({
    'package.json': { name: 'repo', private: true, type: 'module', ...manifest },
    'pnpm-workspace.yaml': 'packages:\n  - packages/*\n',
    'biome.json': { extends: ['@santi020k/pawl/biome'] },
    'scripts/tool.js': 'debugger\n',
    'packages-extra/note.js': 'debugger\n',
    'packages/lib/package.json': { name: 'lib', type: 'module' },
    'packages/lib/src/index.js': 'debugger\n'
  })

  link(root)
  git(root, 'init', '-q', '-b', 'main')
  write(root, { '.gitignore': 'node_modules\n' })
  git(root, 'add', '-A')
  git(root, 'commit', '-qm', 'init')

  return root
}

const debuggers = (findings: readonly { file: string; rule: string }[]): string[] =>
  findings
    .filter(finding => /debugger/i.test(finding.rule))
    .map(finding => finding.file)
    .sort()

describe('the --scope option', () => {
  it('takes all or root, and nothing else', () => {
    expect(checkScope({})).toBeUndefined()
    expect(checkScope({ scope: 'root' })).toBe('root')
    expect(checkScope({ scope: 'all' })).toBe('all')
    expect(() => checkScope({ scope: 'packages' })).toThrow('Unknown --scope "packages". Use all or root.')
  })

  it('is in the help of check and fix', () => {
    expect(helpText('check')).toContain(
      '  --scope <scope>       all (default), or root: only files outside every workspace package,\n'
    )
    expect(helpText('check')).toContain('  $ pawl check --scope root\n')
    expect(helpText('fix')).toContain('  $ pawl fix --scope root\n')
  })
})

describe('a check of the root scope, with the real Biome', { timeout: 60_000 }, () => {
  it('looks only at the files outside every workspace package', async () => {
    const root = workspace()
    const all = await check({ root })
    const scoped = await check({ root, scope: 'root' })

    expect(debuggers(all.findings)).toEqual(['packages-extra/note.js', 'packages/lib/src/index.js', 'scripts/tool.js'])
    expect(debuggers(scoped.findings)).toEqual(['packages-extra/note.js', 'scripts/tool.js'])
    expect(scoped.nothingToCheck).toBe(false)
    // Part of the repository was checked, so the baseline cannot shrink from it.
    expect(scoped.canShrinkBaseline).toBe(false)
  })

  it('reads the workspaces of package.json too', async () => {
    const root = workspace({ workspaces: ['packages/*'] })

    write(root, { 'pnpm-workspace.yaml': 'packages: []\n' })

    expect(debuggers((await check({ root, scope: 'root' })).findings)).toEqual([
      'packages-extra/note.js',
      'scripts/tool.js'
    ])
  })

  it('narrows the files and folders named, even a folder that holds packages', async () => {
    const root = workspace()

    expect(debuggers((await check({ root, scope: 'root', files: ['packages', 'scripts'] })).findings)).toEqual([
      'scripts/tool.js'
    ])
    expect(debuggers((await check({ root, scope: 'root', files: ['.'] })).findings)).toEqual([
      'packages-extra/note.js',
      'scripts/tool.js'
    ])
  })

  it('narrows --changed, and has nothing to check when only packages changed', async () => {
    const root = workspace()

    write(root, { 'packages/lib/src/index.js': 'debugger\ndebugger\n' })

    const onlyPackages = await check({ root, scope: 'root', changed: true })

    expect(onlyPackages.findings).toEqual([])
    expect(onlyPackages.nothingToCheck).toBe(true)

    write(root, { 'scripts/tool.js': 'debugger\ndebugger\n' })

    expect(debuggers((await check({ root, scope: 'root', changed: true })).findings)).toEqual([
      'scripts/tool.js',
      'scripts/tool.js'
    ])
  })

  it('fixes only the root files', async () => {
    const root = workspace()
    const messy = 'export const a=1\n'

    write(root, { 'scripts/format.js': messy, 'packages/lib/src/format.js': messy })
    await check({ root, scope: 'root', fix: true })

    expect(readFileSync(join(root, 'scripts/format.js'), 'utf8')).toBe('export const a = 1\n')
    expect(readFileSync(join(root, 'packages/lib/src/format.js'), 'utf8')).toBe(messy)
  })

  it('checks every file in a repository with no workspace', async () => {
    const root = workspace()

    write(root, { 'pnpm-workspace.yaml': '' })

    const result = await check({ root, scope: 'root' })

    expect(debuggers(result.findings)).toHaveLength(3)
    // The engines walk the repository themselves instead of taking every file by name.
    expect(result.commands).toEqual(['biome check .'])
  })
})

describe('pawl check --scope on the command line', { timeout: 60_000 }, () => {
  const cli = (root: string, ...args: string[]) =>
    spawnSync(process.execPath, [join(PACKAGE_ROOT, 'src/cli.ts'), ...args], {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, CI: '', GITHUB_ACTIONS: '', NO_COLOR: '1', PAWL_AGENT: '0' },
      input: ''
    })

  it('passes the scope to check and fix', () => {
    const root = workspace()
    const result = cli(root, 'check', '--scope', 'root', '--format', 'json')
    const files = (JSON.parse(result.stdout) as { findings: { file: string; rule: string }[] }).findings

    expect(debuggers(files)).toEqual(['packages-extra/note.js', 'scripts/tool.js'])
    expect(cli(root, 'fix', '--scope', 'root', '--format', 'json').status).toBe(1)
  })

  it('refuses an unknown scope, and a scope with --hook', () => {
    const root = workspace()
    const unknown = cli(root, 'check', '--scope', 'everything')

    expect(unknown.status).toBe(2)
    expect(unknown.stderr).toContain('Unknown --scope "everything". Use all or root.')

    const hook = cli(root, 'check', '--hook', '--scope', 'root')

    expect(hook.status).toBe(2)
    expect(hook.stderr).toContain('Leave out --scope.')
  })
})
