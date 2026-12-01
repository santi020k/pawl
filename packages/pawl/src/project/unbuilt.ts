/**
 * Workspace packages that other packages depend on but whose type declarations are not on disk yet.
 * Type-aware lint rules read a dependency's types through its declared entry points; before the
 * package is built they resolve to nothing, and every use of it is reported as `any`.
 */
import { existsSync, readFileSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, isAbsolute, join, normalize, relative, resolve, sep } from 'node:path'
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

/** The conditions TypeScript matches in `exports` without being told: `types` aside, which is the build. */
const DEFAULT_CONDITIONS = ['import', 'require', 'node', 'default']

/** The compiler options of a tsconfig that decide where TypeScript reads a package from. */
interface Resolution {
  /** The conditions TypeScript matches: its defaults and the tsconfig's `customConditions`. */
  conditions: Set<string>
  /** The `paths` entries, with the folder their targets are relative to. */
  paths: Record<string, unknown>
  pathsBase: string
}

/** The compiler options a tsconfig sets, and the folder it is in. */
const configOptions = (file: string): { options: Record<string, unknown>; extends: string[] } => {
  const { value } = readJsonc<unknown>(file)
  const options = isRecord(value) && isRecord(value.compilerOptions) ? value.compilerOptions : {}
  const parents = isRecord(value) ? value.extends : undefined
  const list: unknown[] = Array.isArray(parents) ? parents : [parents]

  return { options, extends: list.filter((entry): entry is string => typeof entry === 'string') }
}

/** How deep pawl follows a chain of tsconfig `extends`. */
const MAX_EXTENDS_DEPTH = 16

/** A tsconfig file read once: its compiler options and what it extends. */
type ConfigCache = Map<string, ReturnType<typeof configOptions>>

const isJsonFile = (path: string): boolean => path.endsWith('.json') && existsSync(path)

/**
 * The file an `extends` entry names, as TypeScript finds it: a path relative to the tsconfig, with
 * `.json` added when it has none, or a package, its `.json` file or its `tsconfig.json`, resolved
 * from the tsconfig's folder. Undefined when there is none.
 */
const extendedFile = (dir: string, spec: string): string | undefined => {
  if (spec.startsWith('./') || spec.startsWith('../') || isAbsolute(spec)) {
    const path = resolve(dir, spec)

    return [path, `${path}.json`].find(isJsonFile)
  }

  const require = createRequire(join(dir, 'package.json'))

  for (const candidate of [...(spec.endsWith('.json') ? [spec] : []), `${spec}.json`, `${spec}/tsconfig.json`]) {
    try {
      const path = require.resolve(candidate)

      if (isJsonFile(path)) return path
    } catch {
      // Not this one. TypeScript skips what it cannot find, and so does pawl.
    }
  }

  return undefined
}

/**
 * A tsconfig and every file it extends, in the order TypeScript applies them: each `extends` entry
 * in turn with its own chain first, later entries over earlier ones, and the file itself last.
 * A chain stops at `MAX_EXTENDS_DEPTH` and at a file it already passed through.
 */
const configLayers = (
  file: string,
  cache: ConfigCache,
  trail: ReadonlySet<string> = new Set(),
  depth = 0
): { dir: string; options: Record<string, unknown> }[] => {
  if (depth > MAX_EXTENDS_DEPTH || trail.has(file)) return []

  const read = cache.get(file) ?? configOptions(file)

  cache.set(file, read)

  const dir = dirname(file)
  const next = new Set([...trail, file])
  const parents = read.extends.flatMap(spec => {
    const parent = extendedFile(dir, spec)

    return parent === undefined ? [] : configLayers(parent, cache, next, depth + 1)
  })

  return [...parents, { dir, options: read.options }]
}

/**
 * A tsconfig's `customConditions`, `paths` and `baseUrl`, with those of every file it extends,
 * by path or by package. `paths` targets are relative to the effective `baseUrl`, or else to the
 * file that sets `paths`.
 */
const configResolution = (file: string, cache: ConfigCache = new Map()): Resolution => {
  let conditions: unknown = []
  let paths: Record<string, unknown> = {}
  let pathsDir = dirname(file)
  let baseUrl: string | undefined

  // As TypeScript does: the last layer to set each option wins, a baseUrl resolves from the folder
  // of the file that sets it, and paths resolve against that baseUrl when there is one, else
  // against the folder of the file that sets paths.
  for (const layer of configLayers(file, cache)) {
    if (Array.isArray(layer.options.customConditions)) conditions = layer.options.customConditions
    if (isRecord(layer.options.paths)) {
      paths = layer.options.paths
      pathsDir = layer.dir
    }
    if (typeof layer.options.baseUrl === 'string') baseUrl = resolve(layer.dir, layer.options.baseUrl)
  }

  const pathsBase = baseUrl ?? pathsDir

  const custom = Array.isArray(conditions)
    ? conditions.filter((entry): entry is string => typeof entry === 'string')
    : []

  return { conditions: new Set([...DEFAULT_CONDITIONS, ...custom]), paths, pathsBase }
}

/**
 * The tsconfig.json TypeScript uses for a package folder: the nearest one from the folder up to the
 * root, or the root's when there is none. `dir` is relative to the root; empty for the root.
 */
const nearestTsconfig = (root: string, dir: string): string => {
  const parts = dir === '' ? [] : dir.split('/')

  for (let depth = parts.length; depth > 0; depth--) {
    const file = join(root, ...parts.slice(0, depth), 'tsconfig.json')

    if (existsSync(file)) return file
  }

  return join(root, 'tsconfig.json')
}

/**
 * What TypeScript resolves an `exports` target to, as it does: the first key it matches, in the
 * order of the object, where `types` always matches. Undefined when nothing matches.
 */
const exportTarget = (value: unknown, conditions: Set<string>, depth = 0): string | undefined => {
  if (depth > MAX_EXPORTS_DEPTH) return undefined

  if (typeof value === 'string') return value

  if (Array.isArray(value)) {
    for (const entry of value) {
      const target = exportTarget(entry, conditions, depth + 1)

      if (target !== undefined) return target
    }

    return undefined
  }

  if (!isRecord(value)) return undefined

  for (const [key, entry] of Object.entries(value))
    if (key === 'types' || key.startsWith('types@') || conditions.has(key)) {
      const target = exportTarget(entry, conditions, depth + 1)

      if (target !== undefined) return target
    }

  return undefined
}

/** The `"."` export of an `exports` field: the field itself unless it maps subpaths. */
const mainExport = (exports: unknown): unknown => {
  if (!isRecord(exports)) return exports

  const keys = Object.keys(exports)

  return keys.some(key => key.startsWith('.')) ? exports['.'] : exports
}

/** A source file TypeScript reads for a path: the path itself, with an extension, or its index. */
const sourceAt = (path: string): string | undefined =>
  [
    path,
    ...['.ts', '.tsx', '.mts', '.cts'].flatMap(extension => [`${path}${extension}`, join(path, `index${extension}`)])
  ].find(candidate => SOURCE.test(candidate) && !DECLARATION.test(candidate) && existsSync(candidate))

/** The folders a package's declared types live in, below the package itself, such as `dist`. */
const typesFolders = (root: string, dir: string, manifest: unknown): string[] =>
  declaredTypes(manifest)
    .map(entry => dirname(entry))
    .filter(folder => folder !== '.' && inside(folder))
    .map(folder => join(root, dir, folder))

const within = (path: string, folder: string): boolean => path === folder || path.startsWith(`${folder}${sep}`)

/**
 * TypeScript reads the package's main entry from its source, so it needs no build: the `"."`
 * export resolves, by the conditions TypeScript matches, to a `.ts` file that exists; or the
 * consumer's tsconfig maps the package's name in `paths` to a source file that exists outside the
 * folders its types are built to. A `name/*` entry alone covers subpaths, not the package itself, so it does not count.
 */
const resolvesToSource = (
  root: string,
  dir: string,
  name: string,
  manifest: unknown,
  resolution: Resolution
): boolean => {
  const built = typesFolders(root, dir, manifest)
  const targets = resolution.paths[name]

  if (
    Array.isArray(targets) &&
    targets.some(target => {
      if (typeof target !== 'string' || target.includes('*')) return false

      const source = sourceAt(resolve(resolution.pathsBase, target))

      return source !== undefined && !built.some(folder => within(source, folder))
    })
  )
    return true

  if (!isRecord(manifest)) return false

  const target = exportTarget(mainExport(manifest.exports), resolution.conditions)

  if (target === undefined || target.includes('*') || DECLARATION.test(target) || !SOURCE.test(target)) return false

  const path = toPosix(normalize(target))

  return inside(path) && existsSync(join(root, dir, path))
}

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
 * needs no build when every package that depends on it reads its main entry from source under its
 * own nearest tsconfig.json, or the root's when it has none: see `resolvesToSource`.
 */
export const unbuiltWorkspacePackages = (root: string, packages: readonly string[]): UnbuiltPackage[] => {
  const manifests = new Map(packages.map(dir => [dir, readJson<unknown>(join(root, dir, 'package.json'))]))
  const byName = new Map<string, string>()

  for (const [dir, manifest] of manifests)
    if (isRecord(manifest) && typeof manifest.name === 'string') byName.set(manifest.name, dir)

  // Each workspace package another one depends on, with the folders of its consumers: '' for the root.
  const consumers = new Map<string, Set<string>>()
  const consume = (consumer: string, manifest: unknown): void => {
    // A package's dependency on itself is not one on another package.
    for (const name of dependencyNames(manifest))
      if (byName.has(name) && byName.get(name) !== consumer)
        consumers.set(name, (consumers.get(name) ?? new Set()).add(consumer))
  }

  consume('', readJson<unknown>(join(root, 'package.json')))
  for (const [dir, manifest] of manifests) consume(dir, manifest)

  // Each consumer reads the package under its own tsconfig; each tsconfig is read once.
  const resolutions = new Map<string, Resolution>()
  const configs: ConfigCache = new Map()
  const resolutionOf = (consumer: string): Resolution => {
    const file = nearestTsconfig(root, consumer)
    const known = resolutions.get(file)

    if (known) return known

    const resolution = configResolution(file, configs)

    resolutions.set(file, resolution)

    return resolution
  }

  return [...consumers.keys()].sort().flatMap(name => {
    const dir = byName.get(name) ?? ''
    const manifest = manifests.get(dir)

    // It needs a build when any one consumer cannot read it from source.
    if (
      [...(consumers.get(name) ?? [])].every(consumer =>
        resolvesToSource(root, dir, name, manifest, resolutionOf(consumer))
      )
    )
      return []

    const missing = declaredTypes(manifest).filter(entry => inside(entry) && !existsSync(join(root, dir, entry)))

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

/** The most files `importedBy` reads, following relative imports, before it gives up. */
export const IMPORT_SCAN_FILES = 2000

/** The most bytes `importedBy` reads before it gives up. */
export const IMPORT_SCAN_BYTES = 20 * 1024 * 1024

/** A relative specifier in quotes: `'./a'`, `"../b/c.js"`. Linear: one class, no nesting. */
const RELATIVE = /["'`](\.{1,2}\/[^"'`\n]*)["'`]/g

/** The extensions TypeScript tries for a relative import, and the source a `.js` one stands for. */
const EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs']

const isFile = (path: string): boolean => {
  try {
    return statSync(path).isFile()
  } catch {
    return false
  }
}

/** The file a relative import names, relative to the root, or undefined when there is none inside it. */
const relativeFile = (root: string, from: string, specifier: string): string | undefined => {
  const base = resolve(root, dirname(from), specifier)
  const stem = base.replace(/\.[cm]?jsx?$/, '')
  const candidates = [
    base,
    ...EXTENSIONS.map(extension => `${stem}${extension}`),
    ...EXTENSIONS.map(extension => join(base, `index${extension}`))
  ]
  const found = candidates.find(isFile)

  if (found === undefined) return undefined

  const path = toPosix(relative(root, found))

  return path.startsWith('../') || path === '..' || isAbsolute(path) ? undefined : path
}

/**
 * The workspace packages whose types reach an unbuilt one: the unbuilt packages, and every package
 * that depends on one of them through workspace dependencies, since its built declarations can
 * re-export it. Each maps to the unbuilt packages it reaches.
 */
const reaching = (
  root: string,
  packages: readonly string[],
  unbuilt: readonly UnbuiltPackage[]
): Map<string, UnbuiltPackage[]> => {
  const dependencies = new Map<string, string[]>()

  for (const dir of packages) {
    const manifest = readJson<unknown>(join(root, dir, 'package.json'))

    if (isRecord(manifest) && typeof manifest.name === 'string')
      dependencies.set(manifest.name, dependencyNames(manifest))
  }

  const reached = new Map<string, UnbuiltPackage[]>()
  const visit = (name: string, trail: Set<string>): UnbuiltPackage[] => {
    const known = reached.get(name)

    if (known) return known
    if (trail.has(name)) return []

    trail.add(name)

    const own = unbuilt.filter(entry => entry.name === name)
    const through = (dependencies.get(name) ?? []).filter(other => other !== name).flatMap(other => visit(other, trail))
    const all = [...new Set([...own, ...through])]

    trail.delete(name)
    reached.set(name, all)

    return all
  }

  for (const entry of unbuilt) reached.set(entry.name, [entry])
  for (const name of dependencies.keys()) visit(name, new Set())

  return new Map([...reached].filter(([, entries]) => entries.length > 0))
}

/**
 * The packages of `unbuilt` that `files` reach: a file names one in quotes, alone or with a
 * subpath, or names a workspace package that depends on one, or imports a relative module that
 * does, followed from file to file. A plain search, not a parse: a quoted name in a string also
 * counts, which only keeps a check blocked that could have run. Past `IMPORT_SCAN_FILES` files or
 * `IMPORT_SCAN_BYTES` read, every unbuilt package counts as reached, so the check stays blocked.
 * `packages` are the workspace package folders, for the dependencies between them.
 */
export const importedBy = (
  root: string,
  files: readonly string[],
  unbuilt: readonly UnbuiltPackage[],
  packages: readonly string[] = [],
  limits: { files: number; bytes: number } = { files: IMPORT_SCAN_FILES, bytes: IMPORT_SCAN_BYTES }
): UnbuiltPackage[] => {
  if (unbuilt.length === 0) return []

  const names = reaching(root, packages, unbuilt)
  const found = new Set<UnbuiltPackage>()
  const queue = files.filter(file => SCRIPT.test(file))
  const seen = new Set(queue)
  let bytes = 0

  for (let index = 0; index < queue.length; index++) {
    if (found.size === unbuilt.length) break
    if (index >= limits.files) return [...unbuilt]

    const file = queue[index] ?? ''
    let text: string

    try {
      text = readFileSync(join(root, file), 'utf8')
    } catch {
      continue
    }

    bytes += text.length
    if (bytes > limits.bytes) return [...unbuilt]

    for (const [name, entries] of names)
      if (["'", '"', '`'].some(quote => text.includes(`${quote}${name}${quote}`) || text.includes(`${quote}${name}/`)))
        for (const entry of entries) found.add(entry)

    for (const match of text.matchAll(RELATIVE)) {
      const next = match[1] === undefined ? undefined : relativeFile(root, file, match[1])

      if (next !== undefined && SCRIPT.test(next) && !seen.has(next)) {
        seen.add(next)
        queue.push(next)
      }
    }
  }

  return unbuilt.filter(entry => found.has(entry))
}
