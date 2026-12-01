/**
 * Workspace packages that other packages depend on but whose type declarations are not on disk yet.
 * Type-aware lint rules read a dependency's types through its declared entry points; before the
 * package is built they resolve to nothing, and every use of it is reported as `any`.
 */
import { existsSync, readFileSync } from 'node:fs'
import { join, normalize } from 'node:path'
import type { SetupIssue } from '../types.ts'
import { toPosix } from '../utils/fs.ts'
import { isRecord, readJson, readJsonc } from '../utils/json.ts'

/** A workspace package whose declared types are missing. */
export interface UnbuiltPackage {
  /** The package's name in its package.json. */
  name: string
  /** Its folder, relative to the root. */
  dir: string
  /** The declared type entry points that do not exist, relative to the package folder. */
  missing: string[]
}

/** How deep pawl reads a nested `exports` map. */
const MAX_EXPORTS_DEPTH = 16

const DECLARATION = /\.d\.[cm]?ts$/

/**
 * The type entry points an `exports` map declares: the values under a `types` condition, and any
 * declaration file it points at. A subpath pattern with `*` names no single file, so it is skipped.
 */
const exportTypes = (value: unknown, typed = false, depth = 0): string[] => {
  if (depth > MAX_EXPORTS_DEPTH) return []

  if (typeof value === 'string') return (typed || DECLARATION.test(value)) && !value.includes('*') ? [value] : []

  if (Array.isArray(value)) return value.flatMap(entry => exportTypes(entry, typed, depth + 1))

  if (!isRecord(value)) return []

  return Object.entries(value).flatMap(([key, entry]) =>
    exportTypes(entry, typed || key === 'types' || key.startsWith('types@'), depth + 1)
  )
}

/** The type entry points a package.json declares, relative to its folder, without repeats. */
export const declaredTypes = (manifest: unknown): string[] => {
  if (!isRecord(manifest)) return []

  const own = [manifest.types, manifest.typings].filter((entry): entry is string => typeof entry === 'string')

  return [...new Set([...own, ...exportTypes(manifest.exports)].map(entry => toPosix(normalize(entry))))]
}

/** An entry point that stays inside the package folder. One that leaves it is not the package's to build. */
const inside = (entry: string): boolean => !entry.startsWith('../') && entry !== '..' && !entry.startsWith('/')

/** A TypeScript source file, which TypeScript reads without a build: not a declaration file. */
const SOURCE = /\.(?:[cm]?ts|tsx)$/

/**
 * The source files an `exports` map points at under a condition other than `types`, such as
 * `development` or `source`, which a project's `customConditions` can resolve without a build.
 */
const exportSources = (value: unknown, depth = 0): string[] => {
  if (depth > MAX_EXPORTS_DEPTH) return []

  if (typeof value === 'string')
    return SOURCE.test(value) && !DECLARATION.test(value) && !value.includes('*') ? [value] : []

  if (Array.isArray(value)) return value.flatMap(entry => exportSources(entry, depth + 1))

  if (!isRecord(value)) return []

  return Object.entries(value).flatMap(([key, entry]) =>
    key === 'types' || key.startsWith('types@') ? [] : exportSources(entry, depth + 1)
  )
}

/**
 * The package names the root tsconfig maps with `compilerOptions.paths`, alone or with `/*`.
 * TypeScript resolves them to wherever the paths point, without the package's build.
 */
const mappedNames = (root: string): Set<string> => {
  const { value } = readJsonc<unknown>(join(root, 'tsconfig.json'))
  const options = isRecord(value) ? value.compilerOptions : undefined
  const paths = isRecord(options) && isRecord(options.paths) ? Object.keys(options.paths) : []

  return new Set(paths.map(key => key.replace(/\/\*$/, '')))
}

/** TypeScript can read the package from its source: an export condition or a tsconfig path leads there. */
const resolvesToSource = (root: string, dir: string, name: string, manifest: unknown, mapped: Set<string>): boolean =>
  mapped.has(name) ||
  (isRecord(manifest) &&
    exportSources(manifest.exports).some(entry => {
      const path = toPosix(normalize(entry))

      return inside(path) && existsSync(join(root, dir, path))
    }))

/** Every dependency a package.json names, of every kind. */
const dependencyNames = (manifest: unknown): string[] => {
  if (!isRecord(manifest)) return []

  return ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'].flatMap(field => {
    const entries = manifest[field]

    return isRecord(entries) ? Object.keys(entries) : []
  })
}

/**
 * The workspace packages that the root or another workspace package depends on, whose declared type
 * entry points do not all exist. `packages` are the package folders relative to the root. A package
 * TypeScript can read from its source, through an export condition such as `development` that
 * points at an existing `.ts` file or a root tsconfig `paths` entry for its name, needs no build.
 */
export const unbuiltWorkspacePackages = (root: string, packages: readonly string[]): UnbuiltPackage[] => {
  const manifests = new Map(packages.map(dir => [dir, readJson<unknown>(join(root, dir, 'package.json'))]))
  const byName = new Map<string, string>()

  for (const [dir, manifest] of manifests)
    if (isRecord(manifest) && typeof manifest.name === 'string') byName.set(manifest.name, dir)

  const depended = new Set(
    [
      ...dependencyNames(readJson<unknown>(join(root, 'package.json'))),
      ...[...manifests].flatMap(([dir, manifest]) =>
        // A package's dependency on itself is not one on another package.
        dependencyNames(manifest).filter(name => byName.get(name) !== dir)
      )
    ].filter(name => byName.has(name))
  )

  const mapped = mappedNames(root)

  return [...depended].sort().flatMap(name => {
    const dir = byName.get(name) ?? ''

    if (resolvesToSource(root, dir, name, manifests.get(dir), mapped)) return []

    const missing = declaredTypes(manifests.get(dir)).filter(
      entry => inside(entry) && !existsSync(join(root, dir, entry))
    )

    return missing.length > 0 ? [{ name, dir, missing }] : []
  })
}

/**
 * The setup problem for workspace packages whose types are not built, for the engine whose
 * type-aware rules would read each of them as `any`. Undefined when there are none.
 */
export const unbuiltIssue = (
  engine: 'ESLint' | 'Oxlint',
  unbuilt: readonly UnbuiltPackage[]
): SetupIssue | undefined =>
  unbuilt.length === 0
    ? undefined
    : {
        code: 'workspace-unbuilt',
        message: `${engine} did not run: its type-aware rules need the types of workspace packages that are not built yet, and would report every use of them as \`any\`. Missing: ${describeUnbuilt(unbuilt)}.`,
        fix: `Build these packages first (${unbuilt.map(({ name }) => name).join(', ')}), then check again.`
      }

/** One line per package, for a setup problem: `@acme/core (packages/core: dist/index.d.ts)`. */
export const describeUnbuilt = (unbuilt: readonly UnbuiltPackage[]): string =>
  unbuilt.map(({ name, dir, missing }) => `${name} (${dir}: ${missing.join(', ')})`).join(', ')

/** Script files that can import a package. */
const SCRIPT = /\.(?:[cm]?[jt]sx?|astro|vue|svelte)$/

/**
 * The packages of `unbuilt` that any of `files` names in quotes, alone or with a subpath, as an
 * import or require does. A plain search, not a parse: a quoted name in a string also counts,
 * which only keeps a check blocked that could have run.
 */
export const importedBy = (
  root: string,
  files: readonly string[],
  unbuilt: readonly UnbuiltPackage[]
): UnbuiltPackage[] => {
  const left = new Set(unbuilt)

  for (const file of files) {
    if (left.size === 0) break
    if (!SCRIPT.test(file)) continue

    let text: string

    try {
      text = readFileSync(join(root, file), 'utf8')
    } catch {
      continue
    }

    for (const entry of [...left])
      if (
        ["'", '"', '`'].some(
          quote => text.includes(`${quote}${entry.name}${quote}`) || text.includes(`${quote}${entry.name}/`)
        )
      )
        left.delete(entry)
  }

  return unbuilt.filter(entry => !left.has(entry))
}
