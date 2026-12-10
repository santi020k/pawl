// Compare catalog defaults with the release that users of this version line can update from.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { RULES } from '../packages/pawl/src/catalog/rules.ts'
import type { Level } from '../packages/pawl/src/types.ts'

type Rule = { name: string; level: Level; strict?: Level; aliases?: readonly string[] }

const rank = { off: 0, warn: 1, error: 2 } as const

export const raisedLevels = (before: readonly Rule[], after: readonly Rule[]): string[] => {
  const previous = new Map(before.map(rule => [rule.name, rule]))
  const problems: string[] = []

  for (const rule of after) {
    // A rule can be renamed in a compatible release if the policy still accepts the old name.
    const names = [rule.name, ...(rule.aliases ?? [])].filter(name => previous.has(name))
    for (const name of names.length > 0 ? names : [rule.name]) {
      const old = previous.get(name)
      const from = old?.level ?? 'off'
      const fromStrict = old?.strict ?? from
      const strict = rule.strict ?? rule.level

      if (rank[rule.level] > rank[from]) problems.push(`${name}: ${from} to ${rule.level}`)
      if (rank[strict] > rank[fromStrict]) problems.push(`${name} (strict): ${fromStrict} to ${strict}`)
    }
  }

  return problems
}

/** Git's newest-first version sort supplies stable tags. A prerelease also compares with the last stable.
 * Before 1.0, only patch updates promise to preserve defaults. */
export const previousStandard = (version: string, tags: readonly string[]): string | undefined => {
  const [major, minor = 0, patch = 0] = version.replace(/-.*/, '').split('.').map(Number)
  return tags.find(tag => {
    if (!/^v\d+\.\d+\.\d+$/.test(tag)) return false

    const [oldMajor, oldMinor = 0, oldPatch = 0] = tag.slice(1).split('.').map(Number)
    return oldMajor === major && (oldMinor === minor ? oldPatch < patch : major !== 0 && oldMinor < minor)
  })
}

export const checkStandard = async (root: string, version: string): Promise<void> => {
  // A shallow checkout can lack the previous tag. Look it up on origin and read that exact object.
  const refs = execFileSync(
    'git',
    ['ls-remote', '--tags', '--refs', '--sort=-version:refname', 'origin', 'refs/tags/v*'],
    {
      cwd: root,
      encoding: 'utf8'
    }
  )
  const tags = new Map<string, string>()
  for (const line of refs.trim().split('\n')) {
    const [object, tag] = line.split('\trefs/tags/')
    if (object && tag) tags.set(tag, object)
  }
  const tag = previousStandard(version, [...tags.keys()])
  if (!tag) return

  // Extract the tagged sources in isolation so that even the catalog's own imports resolve at that release.
  const dir = mkdtempSync(join(tmpdir(), 'pawl-standard-'))
  try {
    const archive = execFileSync(
      'git',
      ['archive', tags.get(tag) as string, 'packages/pawl/src', 'packages/pawl/package.json'],
      {
        cwd: root,
        maxBuffer: 16 * 1024 * 1024
      }
    )
    execFileSync('tar', ['-xf', '-', '-C', dir], { input: archive })
    const catalog = (await import(pathToFileURL(join(dir, 'packages/pawl/src/catalog/rules.ts')).href)) as {
      RULES: Rule[]
    }
    const changes = raisedLevels(catalog.RULES, RULES)
    if (changes.length)
      throw new Error(
        `The standard is stricter than ${tag}. Keep these levels until a breaking release:\n${changes.join('\n')}`
      )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
