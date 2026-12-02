/**
 * Workspace packages that other packages depend on but whose type declarations are not on disk yet.
 * Type-aware lint rules read a dependency's types through its declared entry points; before the
 * package is built they resolve to nothing, and every use of it is reported as `any`.
 */
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { builtinModules, createRequire } from 'node:module'
import { dirname, isAbsolute, join, normalize, relative, resolve } from 'node:path'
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

/** The compiler options of a tsconfig that decide where TypeScript reads a package from. */
interface Resolution {
  /** The tsconfig's `customConditions`. */
  custom: string[]
  /** Bundler resolution, set or implied by `module: preserve`: every import is ESM. */
  bundler: boolean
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
  let moduleResolution: unknown
  let module: unknown
  let paths: Record<string, unknown> = {}
  let pathsDir = dirname(file)
  let baseUrl: string | undefined

  // As TypeScript does: the last layer to set each option wins, a baseUrl resolves from the folder
  // of the file that sets it, and paths resolve against that baseUrl when there is one, else
  // against the folder of the file that sets paths.
  for (const layer of configLayers(file, cache)) {
    if (Array.isArray(layer.options.customConditions)) conditions = layer.options.customConditions
    if (layer.options.moduleResolution !== undefined) moduleResolution = layer.options.moduleResolution
    if (layer.options.module !== undefined) module = layer.options.module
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

  const lower = (value: unknown): string | undefined => (typeof value === 'string' ? value.toLowerCase() : undefined)
  const bundler =
    lower(moduleResolution) === 'bundler' || (moduleResolution === undefined && lower(module) === 'preserve')

  return { custom, bundler, paths, pathsBase }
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

/** The TypeScript sources a JavaScript extension stands for, as TypeScript substitutes them. */
const SUBSTITUTES: Readonly<Record<string, readonly string[]>> = {
  '.js': ['.ts', '.tsx'],
  '.jsx': ['.tsx'],
  '.mjs': ['.mts'],
  '.cjs': ['.cts']
}

/**
 * A source file TypeScript reads for a path: the path itself, with an extension, its index, or the
 * `.ts` file a `.js` path stands for.
 */
const sourceAt = (path: string): string | undefined => {
  const extension = /\.[cm]?jsx?$/.exec(path)?.[0]
  const stem = extension === undefined ? path : path.slice(0, -extension.length)
  const substituted = extension === undefined ? [] : (SUBSTITUTES[extension] ?? []).map(next => `${stem}${next}`)

  return [
    path,
    ...substituted,
    ...['.ts', '.tsx', '.mts', '.cts'].flatMap(next => [`${path}${next}`, join(path, `index${next}`)])
  ].find(candidate => SOURCE.test(candidate) && !DECLARATION.test(candidate) && existsSync(candidate))
}

/**
 * The targets `paths` maps a module name to, as TypeScript picks them: an exact key first, else the
 * pattern with one `*` whose prefix is longest, with the matched part put in place of each `*`.
 */
const pathTargets = (paths: Record<string, unknown>, name: string): string[] => {
  const strings = (value: unknown): string[] =>
    Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : []

  if (Object.hasOwn(paths, name)) return strings(paths[name]).filter(target => !target.includes('*'))

  let best: { prefix: string; match: string; targets: string[] } | undefined

  for (const [key, value] of Object.entries(paths)) {
    const star = key.indexOf('*')

    if (star === -1 || key.indexOf('*', star + 1) !== -1) continue

    const prefix = key.slice(0, star)
    const suffix = key.slice(star + 1)

    if (
      name.length >= prefix.length + suffix.length &&
      name.startsWith(prefix) &&
      name.endsWith(suffix) &&
      (best === undefined || prefix.length > best.prefix.length)
    )
      best = { prefix, match: name.slice(prefix.length, name.length - suffix.length), targets: strings(value) }
  }

  const found = best

  return found === undefined ? [] : found.targets.map(target => target.replaceAll('*', found.match))
}

/** The declaration file TypeScript reads for a JavaScript path, or the path itself when it is one. */
const declarationAt = (path: string): string | undefined => {
  const extension = /\.[cm]?jsx?$/.exec(path)?.[0]
  const stem = extension === undefined ? path : path.slice(0, -extension.length)
  const kinds: Readonly<Record<string, string>> = { '.mjs': '.d.mts', '.cjs': '.d.cts' }
  const kind = (extension === undefined ? undefined : kinds[extension]) ?? '.d.ts'

  return [path, `${stem}${kind}`, `${path}.d.ts`, join(path, 'index.d.ts')].find(
    candidate => DECLARATION.test(candidate) && existsSync(candidate)
  )
}

/** A file TypeScript reads for a path: its source, or a declaration file that exists. */
const typesAt = (path: string): string | undefined => sourceAt(path) ?? declarationAt(path)

/**
 * TypeScript finds what the consumer imports, so the consumer needs no build: the `"."` export
 * resolves, by the conditions TypeScript matches, to a source or declaration file that exists; or
 * the consumer's tsconfig maps the package's name in `paths`, by its exact name or a wildcard
 * pattern, to one. A declared entry point the consumer does not resolve to does not count. The
 * conditions are the ones TypeScript matches in the mode of `file`, the importing file: `import`
 * for ESM, `require` for CommonJS, `node` unless bundler resolution, `default` and the tsconfig's
 * `customConditions`. This is pawl's own reading of TypeScript's rules, for when the project's
 * TypeScript cannot be loaded.
 */
const resolvesToSource = (
  root: string,
  dir: string,
  name: string,
  manifest: unknown,
  resolution: Resolution,
  file: string
): boolean => {
  if (pathTargets(resolution.paths, name).some(target => typesAt(resolve(resolution.pathsBase, target)) !== undefined))
    return true

  if (!isRecord(manifest)) return false

  const conditions = new Set([
    isEsm(resolution.bundler, file) ? 'import' : 'require',
    ...(resolution.bundler ? [] : ['node']),
    'default',
    ...resolution.custom
  ])
  const target = exportTarget(mainExport(manifest.exports), conditions)

  if (target === undefined || target.includes('*')) return false

  const path = toPosix(normalize(target))

  return inside(path) && typesAt(join(root, dir, path)) !== undefined
}

/** The part of TypeScript's API pawl asks where a package resolves, with what it returns read as unknown. */
export interface TypeScriptResolver {
  sys: unknown
  getParsedCommandLineOfConfigFile: (file: string, existing: undefined, host: unknown) => unknown
  resolveModuleName: (
    name: string,
    containingFile: string,
    options: unknown,
    host: unknown,
    cache?: undefined,
    redirectedReference?: undefined,
    resolutionMode?: number
  ) => unknown
  ModuleKind?: unknown
  ModuleResolutionKind?: unknown
}

const isTypeScriptResolver = (value: unknown): value is TypeScriptResolver =>
  isRecord(value) &&
  isRecord(value.sys) &&
  typeof value.getParsedCommandLineOfConfigFile === 'function' &&
  typeof value.resolveModuleName === 'function'

/**
 * The project's own TypeScript, loaded as the project would load it: from the root, else from the
 * first package folder that has it. Undefined when there is none, or it is not one pawl can use.
 */
const projectTypeScript = (root: string, packages: readonly string[]): TypeScriptResolver | undefined => {
  for (const dir of ['', ...packages]) {
    try {
      const loaded: unknown = createRequire(join(root, dir, 'package.json'))('typescript')

      if (isTypeScriptResolver(loaded)) return loaded
    } catch {
      // Not installed there.
    }
  }

  return undefined
}

/**
 * A path in one canonical form, so two spellings of the same file compare equal: the system's own
 * real path, which on Windows expands 8.3 short names such as `RUNNER~1` and follows junctions,
 * with forward slashes and, on Windows, a lower-case drive letter. A path that does not exist is
 * only resolved.
 */
export const canonicalPath = (path: string): string => {
  let real: string

  try {
    real = realpathSync.native(path)
  } catch {
    real = resolve(path)
  }

  const posix = toPosix(real)

  return process.platform === 'win32' ? posix.replace(/^[A-Z]:/, drive => drive.toLowerCase()) : posix
}

/**
 * Where TypeScript resolves the package for one consumer, under that consumer's own tsconfig, as
 * TypeScript itself answers. Undefined when it does not resolve.
 */
const resolvedByTypeScript = (
  ts: TypeScriptResolver,
  options: unknown,
  root: string,
  consumer: string,
  name: string
): string | undefined => resolveModule(ts, options, join(root, consumer, '__pawl_resolve__.ts'), name)

/** A member of one of TypeScript's enums, or its value in TypeScript 5 when the enum is not there. */
const enumValue = (enumeration: unknown, key: string, known: number): number => {
  const value = isRecord(enumeration) ? enumeration[key] : undefined

  return typeof value === 'number' ? value : known
}

/** The `type` of the package.json nearest to a folder, as Node and TypeScript find it. */
const packageType = (dir: string): unknown => {
  for (let current = dir; ; ) {
    const manifest = readJson<unknown>(join(current, 'package.json'))

    if (manifest !== undefined) return isRecord(manifest) ? manifest.type : undefined

    const parent = dirname(current)

    if (parent === current) return undefined

    current = parent
  }
}

/**
 * True when TypeScript reads the imports of a file as ESM: always under bundler resolution, else
 * for `.mts` and `.mjs` files, never for `.cts` and `.cjs`, and for any other file when the nearest
 * package.json says `type: module`.
 */
const isEsm = (bundler: boolean, file: string): boolean => {
  if (bundler || /\.m[jt]s$/.test(file)) return true
  if (/\.c[jt]s$/.test(file)) return false

  return packageType(dirname(file)) === 'module'
}

/**
 * The resolution mode TypeScript uses for an import in a file: ESM, which matches `import`
 * conditions, or CommonJS, which matches `require`. Bundler resolution, which `module: preserve`
 * implies, is always ESM. Otherwise the file's format decides: `.mts` and `.mjs` are ESM, `.cts`
 * and `.cjs` CommonJS, and any other file follows the nearest package.json `type`.
 */
const resolutionMode = (ts: TypeScriptResolver, options: unknown, file: string): number => {
  const esm = enumValue(ts.ModuleKind, 'ESNext', 99)
  const commonjs = enumValue(ts.ModuleKind, 'CommonJS', 1)
  const resolution = isRecord(options) ? options.moduleResolution : undefined
  const module = isRecord(options) ? options.module : undefined

  const bundler =
    resolution === enumValue(ts.ModuleResolutionKind, 'Bundler', 100) ||
    (resolution === undefined && module === enumValue(ts.ModuleKind, 'Preserve', 200))

  return isEsm(bundler, file) ? esm : commonjs
}

/** The file TypeScript resolves `name` to from `containingFile`, or undefined when it does not. */
const resolveModule = (
  ts: TypeScriptResolver,
  options: unknown,
  containingFile: string,
  name: string
): string | undefined => {
  try {
    const mode = resolutionMode(ts, options, containingFile)
    const result = ts.resolveModuleName(name, containingFile, options, ts.sys, undefined, undefined, mode)
    const module = isRecord(result) && isRecord(result.resolvedModule) ? result.resolvedModule : undefined

    return typeof module?.resolvedFileName === 'string' ? module.resolvedFileName : undefined
  } catch {
    return undefined
  }
}

/** The compiler options of a tsconfig as TypeScript parses them, extends and all. Empty when it cannot. */
const parsedOptions = (ts: TypeScriptResolver, file: string): unknown => {
  if (!existsSync(file) || !isRecord(ts.sys)) return {}

  const host = { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => undefined }

  try {
    const parsed = ts.getParsedCommandLineOfConfigFile(file, undefined, host)

    return isRecord(parsed) && isRecord(parsed.options) ? parsed.options : {}
  } catch {
    return {}
  }
}

/**
 * TypeScript finds what the consumer imports: the file it resolves to exists, source or a
 * declaration file, built or not. Only a resolution that fails, or a file that is not there, needs
 * the build; a declared entry point the consumer never resolves to does not.
 */
const resolvedByTypeScriptExists = (resolved: string | undefined): boolean =>
  resolved !== undefined && existsSync(resolved)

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
 * own nearest tsconfig.json, or the root's when it has none. The project's TypeScript answers that
 * when pawl can load it; otherwise pawl's own reading of the rules does: see `resolvesToSource`.
 */
export const unbuiltWorkspacePackages = (
  root: string,
  packages: readonly string[],
  // Not public: a test passes null to use pawl's own reading of the rules instead of TypeScript.
  typescript: TypeScriptResolver | null = projectTypeScript(root, packages) ?? null
): UnbuiltPackage[] => {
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
  const parsed = new Map<string, unknown>()
  const optionsOf = (ts: TypeScriptResolver, consumer: string): unknown => {
    const file = nearestTsconfig(root, consumer)

    if (!parsed.has(file)) parsed.set(file, parsedOptions(ts, file))

    return parsed.get(file)
  }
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

  const fromSource = (consumer: string, dir: string, name: string, manifest: unknown): boolean =>
    typescript === null
      ? resolvesToSource(root, dir, name, manifest, resolutionOf(consumer), join(root, consumer, '__pawl_resolve__.ts'))
      : resolvedByTypeScriptExists(
          resolvedByTypeScript(typescript, optionsOf(typescript, consumer), root, consumer, name)
        )

  return [...consumers.keys()].sort().flatMap(name => {
    const dir = byName.get(name) ?? ''
    const manifest = manifests.get(dir)

    // It needs a build when any one consumer cannot read it from source.
    if ([...(consumers.get(name) ?? [])].every(consumer => fromSource(consumer, dir, name, manifest))) return []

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

/**
 * A module specifier an import, export, `import()` or `require()` names in quotes. Linear: the
 * whitespace before an optional parenthesis and after it are separate runs.
 */
const SPECIFIER = /\b(?:from|import|require)\s*(?:\(\s*)?["'`]([^"'`\n]+)["'`]/g

/** The package a bare specifier names: `@scope/name` or `name`, without a subpath. */
const packageOf = (specifier: string): string => {
  const parts = specifier.split('/')

  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : (parts[0] ?? specifier)
}

/** A Node built-in module, with or without `node:`. */
const isBuiltin = (specifier: string): boolean =>
  specifier.startsWith('node:') || builtinModules.includes(packageOf(specifier))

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
 * A file in the repo as a project path, or undefined when it is outside the root or in
 * node_modules. Both sides are compared in their canonical form; pass the root already in it.
 */
export const repoFile = (canonicalRoot: string, path: string): string | undefined => {
  const file = toPosix(relative(canonicalRoot, canonicalPath(path)))

  if (file === '' || file.startsWith('../') || file === '..' || isAbsolute(file) || /^[a-z]:/i.test(file))
    return undefined

  return file.split('/').includes('node_modules') ? undefined : file
}

/**
 * Where a bare specifier in a scanned file leads: a file in the repo to follow, undefined when it
 * names a package (followed by name instead), or false when pawl cannot tell. With the project's
 * TypeScript, TypeScript resolves it under the file's nearest tsconfig. Without it, pawl reads that
 * tsconfig's `paths`; a specifier that is neither a dependency, a workspace package, a Node built-in
 * nor one of those aliases is one pawl cannot tell.
 */
const aliasFollower = (
  root: string,
  packages: readonly string[],
  ts: TypeScriptResolver | null
): ((file: string, specifier: string) => string | undefined | false) => {
  const options = new Map<string, unknown>()
  const resolutions = new Map<string, Resolution>()
  const configs: ConfigCache = new Map()
  const manifests = new Map<string, unknown>()
  const manifest = (dir: string): unknown => {
    if (!manifests.has(dir)) manifests.set(dir, readJson<unknown>(join(root, dir, 'package.json')))

    return manifests.get(dir)
  }
  const workspaceNames = new Set(
    packages.flatMap(dir => {
      const value = manifest(dir)

      return isRecord(value) && typeof value.name === 'string' ? [value.name] : []
    })
  )
  const rootNames = new Set(dependencyNames(manifest('')))
  // The workspace package a file is in: the longest folder that holds it, or the root.
  const packageDir = (file: string): string =>
    packages.filter(dir => file.startsWith(`${dir}/`)).sort((a, b) => b.length - a.length)[0] ?? ''
  const folderOf = (file: string): string => {
    const dir = toPosix(dirname(file))

    return dir === '.' ? '' : dir
  }

  const canonicalRoot = canonicalPath(root)

  return (file, specifier) => {
    const config = nearestTsconfig(root, folderOf(file))

    if (ts !== null) {
      if (!options.has(config)) options.set(config, parsedOptions(ts, config))

      const resolved = resolveModule(ts, options.get(config), join(root, file), specifier)

      return resolved === undefined ? undefined : repoFile(canonicalRoot, resolved)
    }

    const name = packageOf(specifier)

    if (
      isBuiltin(specifier) ||
      workspaceNames.has(name) ||
      rootNames.has(name) ||
      dependencyNames(manifest(packageDir(file))).includes(name)
    )
      return

    const resolution = resolutions.get(config) ?? configResolution(config, configs)

    resolutions.set(config, resolution)

    for (const target of pathTargets(resolution.paths, specifier)) {
      const source = sourceAt(resolve(resolution.pathsBase, target))
      const found = source === undefined ? undefined : repoFile(canonicalRoot, source)

      if (found !== undefined) return found
    }

    return false
  }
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
 * subpath, or names a workspace package that depends on one, or imports a relative module or a
 * tsconfig `paths` alias that does, followed from file to file. A bare specifier pawl cannot place
 * counts as reaching every one of them. A plain search, not a parse: a quoted name in a string also
 * counts, which only keeps a check blocked that could have run. Past `IMPORT_SCAN_FILES` files or
 * `IMPORT_SCAN_BYTES` read, every unbuilt package counts as reached, so the check stays blocked.
 * `packages` are the workspace package folders, for the dependencies between them.
 */
export const importedBy = (
  root: string,
  files: readonly string[],
  unbuilt: readonly UnbuiltPackage[],
  packages: readonly string[] = [],
  limits: { files: number; bytes: number } = { files: IMPORT_SCAN_FILES, bytes: IMPORT_SCAN_BYTES },
  // Not public: a test passes null to use pawl's own reading of tsconfig paths instead of TypeScript.
  typescript: TypeScriptResolver | null = projectTypeScript(root, packages) ?? null
): UnbuiltPackage[] => {
  if (unbuilt.length === 0) return []

  const names = reaching(root, packages, unbuilt)
  const follow = aliasFollower(root, packages, typescript)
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

    const followed: (string | undefined)[] = []

    for (const match of text.matchAll(RELATIVE))
      followed.push(match[1] === undefined ? undefined : relativeFile(root, file, match[1]))

    // A bare specifier can be a tsconfig paths alias for a file in the repo, such as `@/helper`.
    for (const match of text.matchAll(SPECIFIER)) {
      const specifier = match[1] ?? ''

      // Relative ones are followed above; a workspace package that reaches one is matched by name.
      if (specifier.startsWith('.') || specifier.startsWith('/') || names.has(packageOf(specifier))) continue

      const next = follow(file, specifier)

      // Pawl cannot tell where it leads, so it may reach any of them: the check stays blocked.
      if (next === false) return [...unbuilt]

      followed.push(next)
    }

    for (const next of followed)
      if (next !== undefined && SCRIPT.test(next) && !seen.has(next)) {
        seen.add(next)
        queue.push(next)
      }
  }

  return unbuilt.filter(entry => found.has(entry))
}
