import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { defaultPolicy } from '../src/policy/merge.ts'
import { configIgnores, gitignoreLists, ignoreMatcher } from '../src/project/ignores.ts'
import { planInit } from '../src/setup/init.ts'
import { applyPlan, BACKUPS_IGNORE, planBackupsIgnore } from '../src/setup/plan.ts'
import { planSync } from '../src/setup/sync.ts'
import { project } from './helpers.ts'

const gitignore = (root: string): string => readFileSync(join(root, '.gitignore'), 'utf8')

const gitRepo = (files: Record<string, string | object> = {}): string => {
  const root = project({ 'package.json': { name: 'fixture', private: true, type: 'module' }, ...files })

  spawnSync('git', ['init', '-q'], { cwd: root })

  return root
}

describe('the .gitignore line for config backups', () => {
  it('is appended once, keeping every other line as it was', () => {
    const root = gitRepo({ '.gitignore': 'node_modules\n# build\ndist' })
    const action = planBackupsIgnore(root, true, [])

    expect(action).toMatchObject({ path: '.gitignore', kind: 'update' })
    applyPlan({ actions: action ? [action] : [] })
    expect(gitignore(root)).toBe(`node_modules\n# build\ndist\n${BACKUPS_IGNORE}\n`)

    // Planned again, nothing is left to do, and applying an old plan twice adds nothing.
    expect(planBackupsIgnore(root, true, [])).toBeUndefined()
    action?.apply()
    expect(gitignore(root)).toBe(`node_modules\n# build\ndist\n${BACKUPS_IGNORE}\n`)
  })

  it('keeps Windows line endings', () => {
    const root = gitRepo({ '.gitignore': 'node_modules\r\n' })

    planBackupsIgnore(root, true, [])?.apply()
    expect(gitignore(root)).toBe(`node_modules\r\n${BACKUPS_IGNORE}\r\n`)
  })

  // planBackupsIgnore takes whether the folder is a git repository as an argument and reads only
  // the .gitignore, so these cases need no "git init" of their own.
  it.each([
    '.pawl/backups/',
    '/.pawl/backups',
    '.pawl/backups/**',
    '.pawl/backups/*',
    '.pawl',
    '.pawl/',
    '.pawl/*',
    '.pawl/**',
    '**/.pawl'
  ])('is not added where the line %s already covers the backups', line => {
    expect(planBackupsIgnore(project({ '.gitignore': `${line}\n` }), true, [])).toBeUndefined()
  })

  // Backups are named as biomeWrite names them: biome-<sha256>.json.
  it.each(['biome.json', '.pawl/backups/biome.json', '*.json', '.pawl/backups/*.json', 'biome-*'])(
    'is added where the line %s covers only some backup names, not the folder',
    line => {
      const root = project({ '.gitignore': `${line}\n` })
      const action = planBackupsIgnore(root, true, [])

      expect(action).toMatchObject({ path: '.gitignore', kind: 'update' })
      action?.apply()
      expect(gitignore(root)).toBe(`${line}\n${BACKUPS_IGNORE}\n`)
    }
  )

  it('counts an ignored .pawl folder, which a later ! line cannot take its backups back from', () => {
    // As in git: a file cannot be included again when a folder above it is ignored.
    const notes: string[] = []

    expect(planBackupsIgnore(gitRepo({ '.gitignore': '.pawl/\n!.pawl/backups/\n' }), true, notes)).toBeUndefined()
    expect(notes).toEqual([])
  })

  it('leaves a .gitignore that takes .pawl back in alone, with a note', () => {
    const notes: string[] = []
    const root = gitRepo({ '.gitignore': '.*\n!.pawl\n' })

    expect(planBackupsIgnore(root, true, notes)).toBeUndefined()
    expect(notes[0]).toContain('pawl left it alone')
  })

  it('creates a .gitignore in a git repository with none, and nothing outside git', () => {
    const repo = gitRepo()

    expect(planBackupsIgnore(repo, true, [])).toMatchObject({ kind: 'create' })
    planBackupsIgnore(repo, true, [])?.apply()
    expect(gitignore(repo)).toBe(`${BACKUPS_IGNORE}\n`)

    expect(planBackupsIgnore(project({}), false, [])).toBeUndefined()
  })

  it('reads the .gitignore as git does: the last matching line decides', () => {
    const root = project({ '.gitignore': '.pawl/\n!.pawl/backups/\n' })

    expect(gitignoreLists(root, '.pawl/backups/biome.json')).toBe(false)
    expect(gitignoreLists(root, '.pawl/eslint-cache.json')).toBe(true)
  })
})

describe('init and sync', () => {
  it('init adds the line in a git repository', async () => {
    const root = gitRepo({ '.gitignore': 'node_modules\n' })
    const plan = await planInit({ root, install: false, editor: false, baseline: false })

    expect(plan.actions.map(action => action.path)).toContain('.gitignore')
    applyPlan(plan)
    expect(gitignore(root)).toBe(`node_modules\n${BACKUPS_IGNORE}\n`)
  })

  it('sync adds it only once there are backups', async () => {
    const root = gitRepo({ '.gitignore': 'node_modules\n' })

    expect((await planSync(root)).actions.map(action => action.path)).not.toContain('.gitignore')

    mkdirSync(join(root, '.pawl/backups'), { recursive: true })

    const plan = await planSync(root)

    expect(plan.actions.map(action => action.path)).toContain('.gitignore')
    applyPlan({ actions: plan.actions.filter(action => action.path === '.gitignore') })
    expect(gitignore(root)).toBe(`node_modules\n${BACKUPS_IGNORE}\n`)
  })

  it('sync adds it when it is about to back up a config it rewrites', async () => {
    const root = gitRepo({ '.gitignore': 'node_modules\n', 'biome.json': { extends: ['@santi020k/pawl/biome'] } })
    const paths = (await planSync(root)).actions.map(action => action.path)

    expect(paths.some(path => path.startsWith(BACKUPS_IGNORE))).toBe(true)
    expect(paths).toContain('.gitignore')
  })
})

describe('the engines and pawl’s own checks', () => {
  it('skip the backups, whatever the default ignores say', () => {
    for (const defaultIgnores of [true, false]) {
      const policy = { ...defaultPolicy(), defaultIgnores }

      expect(configIgnores(policy)).toContain('.pawl')
      expect(ignoreMatcher(project({}), policy)('.pawl/backups/biome-abc.json')).toBe(true)
    }
  })
})
