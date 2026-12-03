import { spawnSync } from 'node:child_process'
import { chmodSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { check } from '../src/check/check.ts'
import { exitCode } from '../src/check/result.ts'
import { biomeConfig, biomeProjectConfig } from '../src/engines/biome/config.ts'
import {
  FIX_ROLLED_BACK,
  guardFix,
  type SnapshotEntry,
  snapshotFiles,
  snapshotLimits
} from '../src/engines/biome/fix-guard.ts'
import { defaultPolicy, mergeLayers } from '../src/policy/merge.ts'
import { planInit } from '../src/setup/init.ts'
import { applyPlan } from '../src/setup/plan.ts'
import { link, project, write } from './helpers.ts'

/** An unbraced if/else without semicolons: Biome's fix for noNegationElse joins it into a line that does not parse. */
const NEGATED = 'const ready = Math.random() > 0.5\nconst a = () => 1\nconst b = () => 2\n\nif (!ready) a()\nelse b()\n'

const initialized = async (files: Record<string, string | object>): Promise<string> => {
  const root = project({ 'package.json': { name: 'fixture', private: true, type: 'module' }, ...files })

  link(root)
  applyPlan(await planInit({ root, install: false, editor: false }))

  return root
}

describe("noNegationElse's fix", () => {
  it('is never applied: the standard reports the rule with its fix switched off', () => {
    const rules = (biomeConfig(defaultPolicy()) as { linter: { rules: { style: Record<string, unknown> } } }).linter
      .rules.style

    expect(rules.noNegationElse).toEqual({ level: 'warn', fix: 'none' })
  })

  it("is never applied for noUselessUndefined either, whose fix breaks TypeScript's noImplicitReturns", () => {
    const rules = (biomeConfig(defaultPolicy()) as { linter: { rules: { complexity: Record<string, unknown> } } })
      .linter.rules.complexity

    expect(rules.noUselessUndefined).toEqual({ level: 'warn', fix: 'none' })
  })

  it('stays off at the level a policy sets, under the neutral name, and is gone with the rule', () => {
    const at = (level: 'error' | 'off') =>
      (
        biomeProjectConfig(
          mergeLayers([{ source: 'repo', input: { rules: { 'unicorn/no-negated-condition': level } } }])
        ).linter as { rules: { style: Record<string, unknown> } }
      ).rules.style.noNegationElse

    expect(at('error')).toEqual({ level: 'error', fix: 'none' })
    expect(at('off')).toBe('off')
  })
})

describe('pawl fix, with the real Biome', { timeout: 60_000 }, () => {
  it('leaves an unbraced negated if/else as it is, and still reports it', async () => {
    const root = await initialized({ 'src/a.js': NEGATED })
    const result = await check({ root, fix: true })

    expect(result.setup).toEqual([])
    expect(readFileSync(join(root, 'src/a.js'), 'utf8')).toBe(NEGATED)
    expect(result.findings.map(finding => finding.rule)).toContain('unicorn/no-negated-condition')
  })

  it('leaves `return undefined` for noImplicitReturns, and still reports it', async () => {
    const source =
      'export const first = (items: string[]) => {\n  if (items.length > 0) return items\n\n  return undefined\n}\n'
    const root = await initialized({
      'tsconfig.json': { compilerOptions: { strict: true, noImplicitReturns: true } },
      'src/a.ts': source
    })
    const result = await check({ root, fix: true })

    expect(result.setup).toEqual([])
    expect(readFileSync(join(root, 'src/a.ts'), 'utf8')).toBe(source)
    expect(result.findings.map(finding => finding.rule)).toContain('unicorn/no-useless-undefined')
  })

  it('puts back a file a fix left unparsable, and says so', async () => {
    const root = await initialized({ 'src/a.js': NEGATED, 'src/b.js': 'export const b  =  1\n' })

    // A biome.json pawl did not write: the rule with its fix on, as before pawl switched it off.
    const config = JSON.parse(readFileSync(join(root, 'biome.json'), 'utf8')) as Record<string, unknown>

    write(root, {
      'biome.json': { ...config, linter: { rules: { style: { noNegationElse: { level: 'error', fix: 'safe' } } } } }
    })

    const result = await check({ root, fix: true })

    expect(readFileSync(join(root, 'src/a.js'), 'utf8')).toBe(NEGATED)
    // The other fixes stay.
    expect(readFileSync(join(root, 'src/b.js'), 'utf8')).toBe('export const b = 1\n')

    const own = result.findings.filter(finding => finding.file === 'src/a.js')

    expect(own.find(finding => finding.rule === FIX_ROLLED_BACK)).toMatchObject({
      severity: 'error',
      line: 1,
      message: expect.stringMatching(
        /A fix left this file unparsable \(.+ at line 5\), so pawl put it back as it was\. Only Biome's findings for it are listed; run "pawl check" again/
      )
    })
    // What Biome finds in the file as it is now, not in the broken text.
    expect(own.some(finding => finding.engineRule === 'parse')).toBe(false)
    expect(own.map(finding => finding.rule)).toContain('unicorn/no-negated-condition')
  })
})

describe('pawl fix with gitignore: false, with the real Biome', { timeout: 60_000 }, () => {
  /** A git repo whose .gitignore lists src/ignored.js, which a fix of Biome's breaks. */
  const ignoredBroken = async (gitignore: boolean): Promise<string> => {
    const root = await initialized({
      'pawl.config.json': { gitignore },
      '.gitignore': 'src/ignored.js\n',
      'src/ignored.js': NEGATED,
      'src/kept.js': 'export const kept = 1\n'
    })
    const config = JSON.parse(readFileSync(join(root, 'biome.json'), 'utf8')) as Record<string, unknown>

    write(root, {
      'biome.json': { ...config, linter: { rules: { style: { noNegationElse: { level: 'error', fix: 'safe' } } } } }
    })

    const git = spawnSync('git', ['init', '-q'], { cwd: root, encoding: 'utf8' })

    expect(git.status, git.stderr).toBe(0)

    return root
  }

  it('puts back a git-ignored file the whole-repo fix broke, as the policy checks it', async () => {
    const root = await ignoredBroken(false)
    const result = await check({ root, fix: true })

    expect(readFileSync(join(root, 'src/ignored.js'), 'utf8')).toBe(NEGATED)
    expect(result.findings.filter(finding => finding.rule === FIX_ROLLED_BACK).map(finding => finding.file)).toEqual([
      'src/ignored.js'
    ])
  })

  it('leaves a git-ignored file alone when the policy reads the .gitignore', async () => {
    const root = await ignoredBroken(true)
    const result = await check({ root, fix: true })

    expect(readFileSync(join(root, 'src/ignored.js'), 'utf8')).toBe(NEGATED)
    expect(result.findings.filter(finding => finding.file === 'src/ignored.js')).toEqual([])
  })
})

describe('guardFix', { timeout: 60_000 }, () => {
  it('does nothing when no file changed, and keeps a fix of a file that did not parse before', async () => {
    const root = await initialized({ 'src/ok.js': 'export const a = 1\n', 'src/broken.js': 'export const = 1\n' })
    const snapshot = snapshotFiles(root, ['src/ok.js', 'src/broken.js', 'README.md', 'src/missing.js'])

    expect([...snapshot.keys()]).toEqual(['src/ok.js', 'src/broken.js'])
    expect(await guardFix(root, snapshot)).toEqual({ rolledBack: [], findings: [] })

    // Something changed the broken file, and it still does not parse: the change stays.
    write(root, { 'src/broken.js': 'export const = 2\n' })

    expect(await guardFix(root, snapshot)).toEqual({ rolledBack: [], findings: [] })
    expect(readFileSync(join(root, 'src/broken.js'), 'utf8')).toBe('export const = 2\n')
  })

  it('puts back a changed file that no longer parses', async () => {
    const root = await initialized({ 'src/ok.js': 'export const a = 1\n' })
    const snapshot = snapshotFiles(root, ['src/ok.js'])

    write(root, { 'src/ok.js': 'export const a = \n' })

    const guard = await guardFix(root, snapshot)

    expect(guard.rolledBack).toEqual(['src/ok.js'])
    expect(readFileSync(join(root, 'src/ok.js'), 'utf8')).toBe('export const a = 1\n')
  })

  it("puts back a file larger than Biome's default limit, in a project that raises files.maxSize", async () => {
    // About 1,048,600 bytes: past the 1 MiB Biome skips by default, within the 2 MiB this project allows.
    const large = `${'// padding padding padding padding padding padding padding padding padding\n'.repeat(13_982)}export const a = 1\n`
    const root = await initialized({ 'src/large.js': large })
    const config = JSON.parse(readFileSync(join(root, 'biome.json'), 'utf8')) as Record<string, unknown>
    const files = typeof config.files === 'object' && config.files !== null ? config.files : {}

    write(root, { 'biome.json': { ...config, files: { ...files, maxSize: 2_097_152 } } })

    expect(large.length).toBeGreaterThan(1024 * 1024)

    const snapshot = snapshotFiles(root, ['src/large.js'])
    const entry = snapshot.get('src/large.js')

    expect(entry && 'bytes' in entry).toBe(true)

    write(root, { 'src/large.js': `${large}export const b = \n` })

    const guard = await guardFix(root, snapshot)

    expect(guard.rolledBack).toEqual(['src/large.js'])
    expect(readFileSync(join(root, 'src/large.js'), 'utf8')).toBe(large)
  })

  it('keeps the bytes of a file in another encoding as they are', () => {
    const root = project({})
    // "caf\xe9" in Latin-1: not valid UTF-8, so a round trip through a string would change it.
    const latin1 = Buffer.from('// caf\xe9\nexport const a = 1\n', 'latin1')

    writeFileSync(join(root, 'src.js'), latin1)

    const entry = snapshotFiles(root, ['src.js']).get('src.js')

    expect(entry && 'bytes' in entry && entry.bytes.equals(latin1)).toBe(true)
  })

  it('keeps bytes up to its budget, and past it reports a broken file with how to restore it', async () => {
    const root = await initialized({ 'src/a.js': 'export const a = 1\n', 'src/b.js': 'export const b = 2\n' })
    const snapshot = snapshotFiles(root, ['src/a.js', 'src/b.js'], 20)
    const kinds = [...snapshot.values()].map((entry: SnapshotEntry) => ('bytes' in entry ? 'bytes' : 'stat'))

    expect(kinds).toEqual(['bytes', 'stat'])

    write(root, { 'src/b.js': 'export const b = \n' })

    const guard = await guardFix(root, snapshot)

    expect(guard.rolledBack).toEqual([])
    expect(readFileSync(join(root, 'src/b.js'), 'utf8')).toBe('export const b = \n')
    expect(guard.findings).toMatchObject([
      {
        file: 'src/b.js',
        rule: FIX_ROLLED_BACK,
        severity: 'error',
        message: expect.stringMatching(
          /was not put back\. Review the change with git diff -- "src\/b\.js" and fix it by hand\. Restoring it from git, as with git restore, also discards your own uncommitted changes to it\./
        )
      }
    ])
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'leaves every file as the fix wrote it, and names the one it could not put back',
    async () => {
      const root = await initialized({ 'src/a.js': 'export const a = 1\n', 'src/b.js': 'export const b = 2\n' })
      const snapshot = snapshotFiles(root, ['src/a.js', 'src/b.js'])

      write(root, { 'src/a.js': 'export const a = \n', 'src/b.js': 'export const b = \n' })
      chmodSync(join(root, 'src/b.js'), 0o444)

      try {
        await expect(guardFix(root, snapshot)).rejects.toThrow(
          /^pawl could not put back src\/b\.js \(.+\), so src\/a\.js, src\/b\.js keep what the fix wrote\.$/
        )
      } finally {
        chmodSync(join(root, 'src/b.js'), 0o644)
      }

      expect(readFileSync(join(root, 'src/a.js'), 'utf8')).toBe('export const a = \n')
      expect(readFileSync(join(root, 'src/b.js'), 'utf8')).toBe('export const b = \n')
    }
  )
})

describe('pawl fix past the snapshot budget, with the real Biome', { timeout: 60_000 }, () => {
  it('reports a file it could not put back, and fails', async () => {
    const root = await initialized({ 'src/a.js': NEGATED })
    const config = JSON.parse(readFileSync(join(root, 'biome.json'), 'utf8')) as Record<string, unknown>

    write(root, {
      'biome.json': { ...config, linter: { rules: { style: { noNegationElse: { level: 'error', fix: 'safe' } } } } }
    })

    const budget = snapshotLimits.budget

    snapshotLimits.budget = 0

    try {
      const result = await check({ root, fix: true })

      expect(readFileSync(join(root, 'src/a.js'), 'utf8')).not.toBe(NEGATED)
      expect(result.findings.filter(finding => finding.rule === FIX_ROLLED_BACK)).toMatchObject([
        { file: 'src/a.js', severity: 'error', message: expect.stringContaining('so it was not put back') }
      ])
      expect(exitCode(result, false)).not.toBe(0)
    } finally {
      snapshotLimits.budget = budget
    }
  })
})
