import { matchesGlob } from 'node:path'
import { expandBraces, literalBrackets, toEngineGlob } from '../../project/ignores.ts'

/** Intersect a policy glob with one package without changing the root-relative meaning. */
export const packagePatterns = (patterns: readonly string[], dir: string): string[] => {
  const folders = dir.split('/')
  const project = (pattern: string): string[] => {
    const negated = pattern.startsWith('!')
    const body = negated ? pattern.slice(1) : pattern

    return expandBraces(body).flatMap(expanded => {
      const parts = expanded.split('/')
      const memo = new Map<string, string[]>()
      const visit = (part: number, folder: number): string[] => {
        const key = `${part}:${folder}`
        const cached = memo.get(key)

        if (cached) return cached

        const token = parts[part]
        const name = folders[folder]
        let suffixes: string[]

        if (folder === folders.length) suffixes = part === parts.length ? [] : [parts.slice(part).join('/')]
        else if (token === undefined || name === undefined) suffixes = []
        else if (token === '**') suffixes = [...visit(part + 1, folder), ...visit(part, folder + 1)]
        else {
          // Node's path glob reader does not recognize Biome's backslash-escaped brackets.
          // Use single-character classes only for this comparison; emitted globs keep Biome escaping.
          const nodePattern = token.replaceAll('\\[', '[[]').replaceAll('\\]', '[]]')

          suffixes = matchesGlob(name, nodePattern) ? visit(part + 1, folder + 1) : []
        }

        const result = [...new Set(suffixes)]

        memo.set(key, result)

        return result
      }

      return visit(0, 0).map(suffix => `${negated ? '!' : ''}${literalBrackets(dir)}/${suffix}`)
    })
  }

  return patterns.flatMap(pattern => [...new Set(project(toEngineGlob(pattern)))])
}

/** A package owns its files, but not another workspace nested beneath it. */
export const nestedPackageExclusions = (dir: string, packages: readonly string[]): string[] =>
  packages.filter(candidate => candidate.startsWith(`${dir}/`)).map(candidate => `!${literalBrackets(candidate)}/**`)

/** The part of an engine glob before its first wildcard, with escaped characters kept as they are. */
const literalPrefix = (pattern: string): string => {
  let end = 0

  while (end < pattern.length) {
    const character = pattern[end]

    if (character === '\\') end += 2
    else if (character === '*' || character === '?' || character === '[' || character === '{') break
    else end++
  }

  return pattern.slice(0, Math.min(end, pattern.length))
}

/**
 * True when two lists of engine globs may match a file in common. Whether two globs overlap is not
 * decided here: two patterns may overlap when either starts with `**`, or the literal start of one
 * starts the other. That answers yes too often, never no when they do. Exclusions are left out.
 */
export const mayOverlap = (first: readonly string[], second: readonly string[]): boolean => {
  const positive = (patterns: readonly string[]): string[] => patterns.filter(pattern => !pattern.startsWith('!'))

  return positive(first).some(a =>
    positive(second).some(b => {
      if (a.startsWith('**') || b.startsWith('**')) return true

      const [left, right] = [literalPrefix(a), literalPrefix(b)]

      return left.startsWith(right) || right.startsWith(left)
    })
  )
}
