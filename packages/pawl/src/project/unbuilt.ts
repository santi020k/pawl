/**
 * Workspace packages that other packages import but whose type declarations are not on disk yet.
 * Type-aware lint rules read a dependency's types through its declared entry points; before the
 * package is built they resolve to nothing, and every use of it is reported as `any`.
 */
import { type Dirent, existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { builtinModules, createRequire } from 'node:module'
import { basename, dirname, isAbsolute, join, normalize, relative, resolve, sep } from 'node:path'
import type { SetupIssue } from '../types.ts'
import { codeOf } from '../utils/code.ts'
import { ancestors, toPosix } from '../utils/fs.ts'
import { isRecord, readJson } from '../utils/json.ts'
import { installedVersion, satisfies, validRange } from '../utils/semver.ts'
import { type ListOptions, listFiles } from './files.ts'
import {
  type ConfigCache,
  configResolution,
  ownerConfig,
  type ReferencedProject,
  type Resolution,
  type ResolutionKind,
  referencedProjects,
  resolutionKind
} from './tsconfig.ts'

/** A workspace package that an import of it cannot resolve until it is built. */
export interface UnbuiltPackage {
  /** The package's name in its package.json. */
  name: string
  /** Its folder, relative to the root. */
  dir: string
  /** The type entry points it declares, or implies next to `main`, that do not exist, relative to its folder. */
  missing: string[]
  /** The specifiers of it that are imported, or that it exports, and resolve to no file. */
  specifiers: string[]
}

/** How many files and bytes a scan of imports reads before it gives up. */
export interface ScanLimits {
  files: number
  bytes: number
}

/** The TypeScript version pawl assumes when the project has none installed: the current major. */
const ASSUMED_TYPESCRIPT = '7.0.0'

/** How deep pawl reads a nested `exports` map. */
const MAX_EXPORTS_DEPTH = 16

const DECLARATION = /\.d\.[cm]?ts$/

/** A TypeScript source file, which TypeScript reads without a build: not a declaration file. */
const SOURCE = /\.(?:[cm]?ts|tsx)$/

const JAVASCRIPT = /\.[cm]?jsx?$/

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

/** A package's `exports` field, or undefined when it has none: `null`, as Node reads it, is none too. */
const exportsOf = (manifest: Record<string, unknown>): unknown => manifest.exports ?? undefined

/** The type entry points a package.json declares, relative to its folder, without repeats. */
export const declaredTypes = (manifest: unknown): string[] => {
  if (!isRecord(manifest)) return []

  const own = [manifest.types, manifest.typings].filter((entry): entry is string => typeof entry === 'string')

  return [...new Set([...own, ...exportTypes(manifest.exports)].map(entry => toPosix(normalize(entry))))]
}

/** The declaration file TypeScript looks for next to a JavaScript file: `index.d.ts` for `index.js`. */
const declarationNextTo = (main: string): string => {
  const extension = JAVASCRIPT.exec(main)?.[0]
  const stem = extension === undefined ? main : main.slice(0, -extension.length)
  const kinds: Readonly<Record<string, string>> = { '.mjs': '.d.mts', '.cjs': '.d.cts' }

  return toPosix(normalize(`${stem}${(extension === undefined ? undefined : kinds[extension]) ?? '.d.ts'}`))
}

/**
 * The type entry points a package.json declares, or, when it declares none, the declaration file
 * TypeScript looks for next to its `main`. Relative to its folder.
 */
const expectedTypes = (manifest: unknown): string[] => {
  const declared = declaredTypes(manifest)

  if (declared.length > 0 || !isRecord(manifest) || typeof manifest.main !== 'string') return declared

  return [declarationNextTo(manifest.main)]
}

/** An entry point that stays inside the package folder. One that leaves it is not the package's to build. */
const inside = (entry: string): boolean => !entry.startsWith('../') && entry !== '..' && !entry.startsWith('/')

/**
 * True when a version range of `typesVersions`, or of an `exports` key that starts with `types@`,
 * applies to a TypeScript version, as `>=5.2` does to 5.4. As TypeScript, pawl ignores a range
 * with any part it cannot read, even beside one it can.
 */
const rangeApplies = (range: string, version: string): boolean => validRange(range) && satisfies(version, range)

/**
 * The targets TypeScript tries for an `exports` or `imports` entry, in its order: each key it
 * matches, in the order of the object, where `types` always matches and `types@<range>` when
 * `version` is in the range, and each entry of an array. TypeScript moves on to the next one when
 * a target leads to no file, so a caller takes the first that does.
 */
const exportTargets = (value: unknown, conditions: Set<string>, version: string, depth = 0): string[] => {
  if (depth > MAX_EXPORTS_DEPTH) return []

  if (typeof value === 'string') return [value]

  if (Array.isArray(value)) return value.flatMap(entry => exportTargets(entry, conditions, version, depth + 1))

  if (!isRecord(value)) return []

  return Object.entries(value).flatMap(([key, entry]) =>
    key === 'types' ||
    (key.startsWith('types@') && rangeApplies(key.slice('types@'.length), version)) ||
    conditions.has(key)
      ? exportTargets(entry, conditions, version, depth + 1)
      : []
  )
}

/**
 * What an `exports` or `imports` entry gives an import under its conditions, as TypeScript and Node
 * read it: the first condition that matches, in the order of the object, decides, and `null` there
 * means the subpath is not exported; an array gives a target when any entry does. `none` when no
 * condition matches.
 */
const exportOutcome = (
  value: unknown,
  conditions: Set<string>,
  version: string,
  depth = 0
): 'target' | 'null' | 'none' => {
  if (depth > MAX_EXPORTS_DEPTH) return 'none'
  if (value === null) return 'null'
  if (typeof value === 'string') return 'target'
  if (Array.isArray(value))
    return value.some(entry => exportOutcome(entry, conditions, version, depth + 1) === 'target') ? 'target' : 'none'
  if (!isRecord(value)) return 'none'

  for (const [key, entry] of Object.entries(value)) {
    const matches =
      key === 'types' ||
      (key.startsWith('types@') && rangeApplies(key.slice('types@'.length), version)) ||
      conditions.has(key)
    const outcome = matches ? exportOutcome(entry, conditions, version, depth + 1) : 'none'

    if (outcome !== 'none') return outcome
  }

  return 'none'
}

/** Every file an `exports` entry can lead to, under any condition. */
const exportLeaves = (value: unknown, depth = 0): string[] => {
  if (depth > MAX_EXPORTS_DEPTH) return []
  if (typeof value === 'string') return [value]
  if (Array.isArray(value)) return value.flatMap(entry => exportLeaves(entry, depth + 1))

  return isRecord(value) ? Object.values(value).flatMap(entry => exportLeaves(entry, depth + 1)) : []
}

/** True when an `exports` entry declares types: a `types` condition, or a declaration file it leads to. */
const hasTypes = (value: unknown, depth = 0): boolean => {
  if (depth > MAX_EXPORTS_DEPTH) return false
  if (typeof value === 'string') return DECLARATION.test(value)
  if (Array.isArray(value)) return value.some(entry => hasTypes(entry, depth + 1))

  return (
    isRecord(value) &&
    Object.entries(value).some(
      ([key, entry]) => key === 'types' || key.startsWith('types@') || hasTypes(entry, depth + 1)
    )
  )
}

/** True when an `exports` field maps subpaths, such as `"."` and `"./extra"`, not conditions. */
const mapsSubpaths = (exports: unknown): exports is Record<string, unknown> =>
  isRecord(exports) && Object.keys(exports).some(key => key.startsWith('.'))

/**
 * The entry of a map of `exports` subpaths, `imports` names or `paths` for a key, as TypeScript
 * finds it: the exact key, else the pattern with one `*` whose prefix is longest, with what the
 * `*` matched. Between equal prefixes, `exports` and `imports` take the longer pattern, as Node
 * does, and `paths` the first. Undefined when the map has no entry for it.
 */
const mapEntry = (
  map: Record<string, unknown>,
  key: string,
  rule: 'node' | 'paths' = 'node'
): { value: unknown; match?: string } | undefined => {
  if (Object.hasOwn(map, key)) return { value: map[key] }

  let best: { prefix: string; pattern: string; value: unknown; match: string } | undefined

  for (const [pattern, value] of Object.entries(map)) {
    const star = pattern.indexOf('*')

    if (star === -1 || pattern.indexOf('*', star + 1) !== -1) continue

    const prefix = pattern.slice(0, star)
    const suffix = pattern.slice(star + 1)
    // Node's PATTERN_KEY_COMPARE, which TypeScript follows for exports and imports: the longer
    // prefix, then the longer pattern. For paths TypeScript keeps the first of equal prefixes.
    const better =
      best === undefined ||
      prefix.length > best.prefix.length ||
      (rule === 'node' && prefix.length === best.prefix.length && pattern.length > best.pattern.length)

    if (key.length >= prefix.length + suffix.length && key.startsWith(prefix) && key.endsWith(suffix) && better)
      best = { prefix, pattern, value, match: key.slice(prefix.length, key.length - suffix.length) }
  }

  return best && { value: best.value, match: best.match }
}

/**
 * The entry of an `exports` field for a subpath (`"."` or `"./extra"`). Undefined when the field
 * does not export the subpath.
 */
const exportEntry = (exports: unknown, subpath: string): { value: unknown; match?: string } | undefined => {
  if (!mapsSubpaths(exports)) return subpath === '.' && exports !== undefined ? { value: exports } : undefined

  return mapEntry(exports, subpath)
}

/**
 * True when a file is one TypeScript can read types for: a script or declaration file, or a path
 * without an extension, which TypeScript completes. A stylesheet, JSON file, image or `.astro`
 * component is not, and no build of declarations makes it one.
 */
const scriptPath = (path: string): boolean => {
  const name = path.split('/').at(-1) ?? ''

  return !name.includes('.') || /\.[cm]?[jt]sx?$/.test(name)
}

/**
 * True when a subpath of a package is a type entry point: one TypeScript would read declarations
 * for. A package with `exports` is judged by the files its entry for the subpath leads to, and one
 * without by the subpath itself. An entry that leads only to CSS, JSON, images or components is not
 * one, so its import never needs a build of declarations.
 */
const typeEntryPoint = (manifest: Record<string, unknown>, subpath: string): boolean => {
  const exports = exportsOf(manifest)

  if (exports === undefined) return subpath === '.' || scriptPath(subpath)

  const entry = exportEntry(exports, subpath)

  if (entry === undefined) return true

  const leaves = exportLeaves(entry.value).map(leaf =>
    entry.match === undefined ? leaf : leaf.replaceAll('*', entry.match)
  )

  return leaves.length === 0 || leaves.some(scriptPath)
}

/** The subpath of a package an import of it names: `"."` for the package, `"./extra"` for `name/extra`. */
const subpathOf = (name: string, specifier: string): string => {
  const rest = specifier.slice(name.length)

  return rest === '' ? '.' : `.${rest}`
}

/**
 * True when a package declares the types of one of its subpaths, so TypeScript reading its
 * JavaScript instead means the declarations are not built: a `types` condition in its `exports`
 * entry, or, without `exports` or under resolution that ignores them, `types` or `typings` for
 * the package itself.
 */
const declaresTypes = (manifest: Record<string, unknown>, subpath: string, readsExports: boolean): boolean => {
  const exports = exportsOf(manifest)

  if (readsExports && exports !== undefined) {
    const entry = exportEntry(exports, subpath)

    return entry !== undefined && hasTypes(entry.value)
  }

  return subpath === '.' && (typeof manifest.types === 'string' || typeof manifest.typings === 'string')
}

/**
 * The subpaths a package exports by name that are type entry points: every key of its `exports`
 * without a `*` that leads to a script or declaration file, or only `"."`.
 */
const exportedSubpaths = (manifest: Record<string, unknown> | undefined): string[] => {
  const exports = manifest === undefined ? undefined : exportsOf(manifest)

  if (!mapsSubpaths(exports)) return ['.']

  return Object.keys(exports).filter(
    key => key.startsWith('.') && !key.includes('*') && manifest !== undefined && typeEntryPoint(manifest, key)
  )
}

/**
 * The module name TypeScript maps through `typesVersions` for an import of a package without
 * `exports`: the subpath, as `utils` for `./utils`, or for the package itself the file its
 * `typings`, `types` or `main` names, in that order, relative to the package, else `index`.
 */
const typesVersionsName = (manifest: Record<string, unknown>, subpath: string): string => {
  if (subpath !== '.') return subpath.slice(2)

  const entry = [manifest.typings, manifest.types, manifest.main].find(
    (field): field is string => typeof field === 'string'
  )

  return entry === undefined ? 'index' : toPosix(normalize(entry)).replace(/^\.\//, '')
}

/**
 * The paths a package's `typesVersions` map an import to for a TypeScript version, as TypeScript
 * reads them for a package without `exports`: the first range that applies, then the module name
 * (see `typesVersionsName`) matched as a `paths` key. Undefined when no pattern matches, and
 * TypeScript reads the package as if it had none; once one matches, only its targets count, even
 * when none of them exists.
 */
const typesVersionsTargets = (
  manifest: Record<string, unknown>,
  subpath: string,
  version: string
): string[] | undefined => {
  const versions = manifest.typesVersions

  if (!isRecord(versions)) return undefined

  const range = Object.keys(versions).find(key => rangeApplies(key, version))
  const map = range === undefined ? undefined : versions[range]

  return isRecord(map) ? pathMatch(map, typesVersionsName(manifest, subpath)) : undefined
}

/** The specifier that imports a subpath of a package: `name` for `"."`, `name/extra` for `"./extra"`. */
const specifierOf = (name: string, subpath: string): string => (subpath === '.' ? name : `${name}${subpath.slice(1)}`)

/** The extensions TypeScript tries for a path, by the extension it is written with, in its order. */
const TRY_ORDER: Readonly<Record<string, readonly string[]>> = {
  '': ['.ts', '.tsx', '.d.ts', '.js', '.jsx'],
  '.ts': ['.ts', '.tsx', '.d.ts', '.js', '.jsx'],
  '.js': ['.ts', '.tsx', '.d.ts', '.js', '.jsx'],
  '.tsx': ['.tsx', '.ts', '.d.ts', '.jsx', '.js'],
  '.jsx': ['.tsx', '.ts', '.d.ts', '.jsx', '.js'],
  '.mts': ['.mts', '.d.mts', '.mjs'],
  '.mjs': ['.mts', '.d.mts', '.mjs'],
  '.cts': ['.cts', '.d.cts', '.cjs'],
  '.cjs': ['.cts', '.d.cts', '.cjs']
}

/** The script extension a path is written with: `.d.ts` and its kin, or one of `TRY_ORDER`. */
const WRITTEN = /\.d\.[cm]?ts$|\.[cm]?[jt]sx?$/

/**
 * The files TypeScript tries for a path, in its order: a declaration file as it is; otherwise the
 * path without its script extension with each extension `TRY_ORDER` gives for it, so `./a.js`
 * finds `a.ts` before `a.js`; and, for a path without one, its `index` the same way. A path whose
 * extension is another one, such as `./v1.2`, is read as one without. Each extension is tried
 * with each of the tsconfig's `moduleSuffixes` in turn, as TypeScript's `tryFile` does.
 */
const candidatesOf = (path: string, suffixes: readonly string[] = ['']): string[] => {
  const written = WRITTEN.exec(path)?.[0] ?? ''
  const stem = path.slice(0, path.length - written.length)
  // TypeScript tries each `moduleSuffixes` entry before each extension, as `index.native.ts` for `.native`.
  const each = (base: string, extension: string): string[] => suffixes.map(suffix => `${base}${suffix}${extension}`)

  if (DECLARATION.test(written)) return each(stem, written)

  const order = TRY_ORDER[written] ?? []

  return [
    ...order.flatMap(next => each(stem, next)),
    ...(written === '' ? order.flatMap(next => each(join(path, 'index'), next)) : [])
  ]
}

const isFile = (path: string): boolean => {
  try {
    return statSync(path).isFile()
  } catch {
    return false
  }
}

/** What a file lookup needs from a tsconfig: its `moduleSuffixes`, and the TypeScript version for `typesVersions`. */
type Lookup = Pick<Resolution, 'moduleSuffixes' | 'version'>

/** The file TypeScript reads for a path: the first of `candidatesOf` that exists. */
const fileAt = (path: string, lookup?: Lookup, depth = 0): string | undefined => {
  const candidates = candidatesOf(path, lookup?.moduleSuffixes)
  const written = WRITTEN.exec(path)?.[0] ?? ''

  if (written !== '') return candidates.find(isFile)

  // A path without an extension: its files first, then, for a folder, its package.json and its index.
  const files = candidates.filter(candidate => !candidate.startsWith(`${join(path, 'index')}`))
  const found = files.find(isFile)

  if (found !== undefined) return found

  const folder = folderEntry(path, lookup, depth)

  if (folder !== undefined) return folder.file

  return candidates.slice(files.length).find(isFile)
}

/** How deep pawl follows a folder's package.json to another folder. */
const MAX_FOLDER_DEPTH = 4

/**
 * The file a folder's package.json leads to, as TypeScript reads a folder it imports by path: its
 * `typesVersions` for the file `typings`, `types` or `main` names, or `index`, and once a pattern
 * matches only its targets; else that file. `{ file: undefined }` when the package.json decides
 * and leads nowhere, as a matched `typesVersions` pattern does; undefined when it does not decide,
 * so the folder's index is read.
 */
const folderEntry = (
  folder: string,
  lookup: Lookup | undefined,
  depth: number
): { file: string | undefined } | undefined => {
  if (depth >= MAX_FOLDER_DEPTH) return undefined

  const manifest = readJson<unknown>(join(folder, 'package.json'))

  if (!isRecord(manifest)) return undefined

  const mapped = typesVersionsTargets(manifest, '.', lookup?.version ?? ASSUMED_TYPESCRIPT)

  if (mapped !== undefined)
    return { file: mapped.map(target => fileAt(resolve(folder, target), lookup, depth + 1)).find(Boolean) }

  const entry = [manifest.typings, manifest.types, manifest.main].find(
    (field): field is string => typeof field === 'string'
  )
  const file = entry === undefined ? undefined : fileAt(resolve(folder, entry), lookup, depth + 1)

  return file === undefined ? undefined : { file }
}

/** The source or declaration file TypeScript reads for a path, when the file it reads is one. */
const typesAt = (path: string, lookup?: Lookup): string | undefined => {
  const found = fileAt(path, lookup)

  return found !== undefined && SOURCE.test(found) ? found : undefined
}

/** The file TypeScript reads for a path, when it is JavaScript, which has no types of its own. */
const javascriptAt = (path: string, lookup?: Lookup): string | undefined => {
  const found = fileAt(path, lookup)

  return found !== undefined && JAVASCRIPT.test(found) ? found : undefined
}

/**
 * The targets `paths` maps a module name to, as TypeScript picks them: an exact key first, else the
 * pattern with one `*` whose prefix is longest, with the matched part put in place of each `*`.
 */
const pathTargets = (paths: Record<string, unknown>, name: string): string[] => pathMatch(paths, name) ?? []

/** The targets of `pathTargets`, or undefined when no key of `paths` matches the name at all. */
const pathMatch = (paths: Record<string, unknown>, name: string): string[] | undefined => {
  const strings = (value: unknown): string[] =>
    Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : []

  if (Object.hasOwn(paths, name)) return strings(paths[name]).filter(target => !target.includes('*'))

  const found = mapEntry(paths, name, 'paths')

  if (found === undefined) return undefined

  const match = found.match ?? ''

  return strings(found.value).map(target => target.replaceAll('*', match))
}

/** The source extensions a build output's flavor comes from: `m` for `.mjs` and `.d.mts`, `c` for CommonJS. */
const SOURCES_OF: Readonly<Record<string, readonly string[]>> = { m: ['.mts'], c: ['.cts'] }

/**
 * The source of a file a build writes, in a project the consumer's tsconfig references.
 * The TypeScript language service and oxlint-tsgolint read that source in place of the output, so
 * the output need not exist: `dist/index.d.ts` under `outDir: dist` stands for `src/index.ts`
 * under `rootDir: src`, or under the project folder, or its `src`, when `rootDir` is not set.
 */
const redirectedSource = (path: string, projects: readonly ReferencedProject[]): string | undefined => {
  for (const { dir, rootDir, outDir } of projects) {
    if (outDir === undefined) continue

    const below = toPosix(relative(outDir, path))

    if (below === '' || below.startsWith('../') || isAbsolute(below)) continue

    const output = /\.d\.([cm]?)ts$/.exec(below) ?? /\.([cm]?)jsx?$/.exec(below)
    const flavor = output?.[1]
    const stem = below.slice(0, below.length - (output?.[0].length ?? 0))
    const extensions = SOURCES_OF[flavor ?? ''] ?? ['.ts', '.tsx']

    for (const base of rootDir === undefined ? [dir, join(dir, 'src')] : [rootDir])
      for (const extension of extensions)
        for (const candidate of [join(base, `${stem}${extension}`), join(base, stem, `index${extension}`)])
          if (existsSync(candidate)) return candidate
  }

  return undefined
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
  getEmitModuleResolutionKind?: unknown
  resolveTypeReferenceDirective?: unknown
  version?: unknown
  ModuleKind?: unknown
  ModuleResolutionKind?: unknown
}

/**
 * True when a loaded `typescript` has the API pawl calls. TypeScript 7 has no JavaScript API, so
 * it is not one, and pawl applies TypeScript's rules itself.
 */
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

/** The version of the project's TypeScript, as installed at the root or in a package folder. */
const typescriptVersion = (root: string, packages: readonly string[], ts: TypeScriptResolver | null): string => {
  if (ts !== null && typeof ts.version === 'string') return ts.version

  for (const dir of ['', ...packages]) {
    const version = installedVersion(join(root, dir), 'typescript')

    if (version !== undefined) return version
  }

  return ASSUMED_TYPESCRIPT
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

/** A member of one of TypeScript's enums, or its value in TypeScript 5 when the enum is not there. */
export const enumValue = (enumeration: unknown, key: string, known: number): number => {
  const value = isRecord(enumeration) ? enumeration[key] : undefined

  return typeof value === 'number' ? value : known
}

/**
 * How an import names a module: a static import, export or `/// <reference types>`, an `import()`,
 * a `require()`, or one whose `resolution-mode` attribute asks for ESM or CommonJS.
 */
export type Usage = 'static' | 'dynamic' | 'require' | 'import-mode' | 'require-mode' | 'automatic'

/** One module an import in a file names, and how. */
interface Import {
  specifier: string
  usage: Usage
  /** The JSX runtime TypeScript imports into a JSX file itself, with no import written. */
  implicit?: boolean
  /** A `/// <reference types>` directive or a tsconfig `types` entry: a type reference, not a module. */
  typeReference?: boolean
  /** For a type reference mapped to its package, as `@types/custom`, the name it was written with. */
  reference?: string
}

/** The compiler options a parsed tsconfig gives TypeScript, and the resolution they mean. */
interface Parsed {
  options: unknown
  kind: ResolutionKind
  /** `module: commonjs`, under which TypeScript reads even the imports of bundler resolution as CommonJS. */
  commonjs: boolean
}

/** A workspace package: its folder, relative to the root, and its package.json. */
interface Workspace {
  dir: string
  manifest: Record<string, unknown>
}

/** What a check reads once and shares: package.json files, tsconfig files, answers and the file list. */
interface Context {
  root: string
  packages: readonly string[]
  ts: TypeScriptResolver | null
  version: string
  major: number
  byName: Map<string, Workspace>
  configs: ConfigCache
  files: () => string[]
  manifest: (dir: string) => unknown
  packageType: (dir: string) => unknown
  owner: (file: string) => string
  /**
   * The tsconfig of the program a traversal reads files for: TypeScript resolves every file of a
   * program with that program's options, not each file's own tsconfig. Undefined outside one.
   */
  program: string | undefined
  /** The tsconfig whose options resolve an import in a file: the program's, else the file's own. */
  config: (file: string) => string
  resolution: (config: string) => Resolution
  parsed: (config: string) => Parsed
  references: (config: string) => ReferencedProject[]
  installed: (dir: string, name: string) => boolean
  /**
   * The folders of a package in each node_modules folder from a folder in the repo up to the root,
   * nearest first, absolute. TypeScript passes on to the next when one leads to no types.
   */
  installedFolders: (dir: string, name: string) => string[]
  /**
   * True when the installed package in a folder, absolute and canonical, can lead TypeScript to a
   * workspace package: it depends on one at runtime, or on an installed package that can, in turn.
   */
  dependencyReaches: (folder: string) => boolean
  /** The file in the repo a relative import in a file leads to, as TypeScript resolves it in its mode. */
  relative: (file: string, specifier: string, usage: Usage) => string | undefined
  answers: Map<string, Answer>
}

/** What resolving one import found: whether TypeScript reads types for it, and from which file. */
interface Answer {
  ok: boolean
  file?: string
  /**
   * The import was read from a copy of the package an install put in node_modules, not the
   * workspace's own folder: a build of the workspace package does not change what it finds.
   */
  installedCopy?: boolean
}

/** The workspace packages by name, with their folders and manifests. */
const workspaceManifests = (root: string, packages: readonly string[]): Map<string, Workspace> => {
  const byName = new Map<string, Workspace>()

  for (const dir of packages) {
    const manifest = readJson<unknown>(join(root, dir, 'package.json'))

    if (isRecord(manifest) && typeof manifest.name === 'string') byName.set(manifest.name, { dir, manifest })
  }

  return byName
}

/** A function of a string that computes each answer once. */
const memo = <T>(compute: (key: string) => T): ((key: string) => T) => {
  const cache = new Map<string, { value: T }>()

  return key => {
    const known = cache.get(key)

    if (known) return known.value

    const value = compute(key)

    cache.set(key, { value })

    return value
  }
}

/** The resolution of parsed compiler options, as TypeScript itself computes it when it can. */
/** The part of TypeScript's API that tells how it resolves under a set of options. */
interface ModeApi {
  getEmitModuleResolutionKind?: unknown
  ModuleKind?: unknown
  ModuleResolutionKind?: unknown
}

const parsedKind = (ts: ModeApi, options: unknown, major: number): ResolutionKind => {
  const computed =
    typeof ts.getEmitModuleResolutionKind === 'function' ? ts.getEmitModuleResolutionKind(options) : undefined
  const value = computed ?? (isRecord(options) ? options.moduleResolution : undefined)

  if (value === enumValue(ts.ModuleResolutionKind, 'Bundler', 100)) return 'bundler'
  if (
    value === enumValue(ts.ModuleResolutionKind, 'Node16', 3) ||
    value === enumValue(ts.ModuleResolutionKind, 'NodeNext', 99)
  )
    return 'node16'
  if (value !== undefined) return 'node10'

  const module = isRecord(options) ? options.module : undefined
  const names: Readonly<Record<number, string>> = {
    [enumValue(ts.ModuleKind, 'Node16', 100)]: 'node16',
    [enumValue(ts.ModuleKind, 'NodeNext', 199)]: 'nodenext',
    [enumValue(ts.ModuleKind, 'Preserve', 200)]: 'preserve'
  }

  return resolutionKind(undefined, typeof module === 'number' ? names[module] : undefined, major)
}

/**
 * The compiler options of a tsconfig as TypeScript parses them, extends and all. Empty when it
 * cannot. The host lists no folder, so TypeScript does not walk the project for the files the
 * tsconfig includes, which pawl does not need.
 */
const parsedOptions = (ts: TypeScriptResolver, file: string): unknown => {
  if (!existsSync(file) || !isRecord(ts.sys)) return {}

  const host = { ...ts.sys, readDirectory: () => [], onUnRecoverableConfigFileDiagnostic: () => undefined }

  try {
    const parsed = ts.getParsedCommandLineOfConfigFile(file, undefined, host)

    return isRecord(parsed) && isRecord(parsed.options) ? parsed.options : {}
  } catch {
    return {}
  }
}

/**
 * The files a tsconfig includes, as TypeScript lists them for its program: its `files`, and what
 * its `include` patterns match less its `exclude` patterns, or, without them, its `outDir` and
 * `declarationDir`. Each path in its canonical form. Undefined when TypeScript cannot parse it.
 */
const parsedFileNames = (ts: TypeScriptResolver, file: string): Set<string> | undefined => {
  if (!existsSync(file) || !isRecord(ts.sys)) return undefined

  try {
    const parsed = ts.getParsedCommandLineOfConfigFile(file, undefined, {
      ...ts.sys,
      onUnRecoverableConfigFileDiagnostic: () => undefined
    })
    const names = isRecord(parsed) && Array.isArray(parsed.fileNames) ? parsed.fileNames : undefined

    return names?.every(name => typeof name === 'string') ? new Set(names.map(name => canonicalPath(name))) : undefined
  } catch {
    return undefined
  }
}

const context = (
  root: string,
  packages: readonly string[],
  ts: TypeScriptResolver | null,
  listing: ListOptions = {}
): Context => {
  const version = typescriptVersion(root, packages, ts)
  const major = Number.parseInt(version, 10) || Number.parseInt(ASSUMED_TYPESCRIPT, 10)
  const configs: ConfigCache = new Map()
  let files: string[] | undefined
  const manifest = memo(dir => readJson<unknown>(join(root, dir, 'package.json')))
  // The `type` of the package.json nearest to a folder, as Node and TypeScript find it.
  const packageType = memo((dir): unknown => {
    const read = readJson<unknown>(join(dir, 'package.json'))

    if (read !== undefined) return isRecord(read) ? read.type : undefined

    const parent = dirname(dir)

    return parent === dir ? undefined : packageType(parent)
  })
  const resolution = memo(config => configResolution(config, configs, version))
  const byName = workspaceManifests(root, packages)
  // With TypeScript, the file list it parses for each tsconfig decides which one owns a TypeScript
  // file that exists. It lists JavaScript only under `allowJs`, so pawl's own reading places the rest.
  const fileNames = new Map<string, Set<string> | undefined>()
  const owns = (config: string, file: string): boolean | undefined => {
    if (ts === null || !SOURCE.test(file) || !existsSync(file)) return undefined
    if (!fileNames.has(config)) fileNames.set(config, parsedFileNames(ts, config))

    return fileNames.get(config)?.has(canonicalPath(file))
  }
  const owner = memo(file => ownerConfig(root, file, configs, owns))
  const relatives = new Map<string, { file: string | undefined }>()
  const canonicalRoot = canonicalPath(root)
  const parsed = memo((config): Parsed => {
    if (ts === null) {
      const { kind, commonjs } = resolution(config)

      return { options: {}, kind, commonjs }
    }

    const options = parsedOptions(ts, config)
    const module = isRecord(options) ? options.module : undefined

    return {
      options,
      kind: parsedKind(ts, options, major),
      commonjs: module !== undefined && module === enumValue(ts.ModuleKind, 'CommonJS', 1)
    }
  })

  // Per installed package folder, once a search has established it. Each question walks the
  // installed packages its folder leads to once each, breadth first, so a graph dense with cycles
  // costs one read per package. A walk that finds a workspace package marks the packages on its path
  // there as reaching one; a walk that ends without finding one marks every package it passed.
  const reaching = new Map<string, boolean>()
  const dependencyReaches = (folder: string): boolean => {
    const known = reaching.get(folder)

    if (known !== undefined) return known

    // Each package the walk reached, with the one it came from.
    const from = new Map<string, string | undefined>([[folder, undefined]])
    const queue = [folder]
    const mark = (end: string): boolean => {
      for (let at: string | undefined = end; at !== undefined; at = from.get(at)) reaching.set(at, true)

      return true
    }

    for (const current of queue) {
      if (reaching.get(current) === true) return mark(current)
      if (reaching.get(current) === false) continue

      const names = runtimeDependencyNames(readJson<unknown>(join(current, 'package.json')))

      if (names.some(name => byName.has(name))) return mark(current)

      for (const name of names) {
        const installed = nodeModulesFolder(current, name)
        const next = installed === undefined ? undefined : canonicalPath(installed)

        if (next !== undefined && !from.has(next)) {
          from.set(next, current)
          queue.push(next)
        }
      }
    }

    for (const passed of queue) reaching.set(passed, false)

    return false
  }
  const ctx: Context = {
    root,
    packages,
    ts,
    version,
    major,
    byName,
    configs,
    files: () => {
      files ??= listFiles(root, listing)

      return files
    },
    manifest,
    packageType,
    owner,
    program: undefined,
    config: path => ctx.program ?? owner(path),
    resolution,
    parsed,
    references: memo(config => referencedProjects(config, configs)),
    // A package Node finds from a folder in the repo: in a node_modules folder from there up to the root.
    installed: (dir, name) => {
      for (let current = dir; ; current = dirname(current)) {
        if (existsSync(join(root, current, 'node_modules', name))) return true
        if (current === '' || current === '.') return false
      }
    },
    installedFolders: (dir, name) => {
      const found: string[] = []

      for (let current = dir; ; current = dirname(current)) {
        const folder = join(root, current, 'node_modules', name)

        if (existsSync(join(folder, 'package.json'))) found.push(folder)
        if (current === '' || current === '.') return found
      }
    },
    dependencyReaches: folder => dependencyReaches(folder),
    relative: (file, specifier, usage) => {
      const path = join(root, file)
      const config = ctx.config(path)
      const options = parsed(config)
      const esm = isEsm(ctx, options, path, usage)
      const key = `${config}\0${toPosix(dirname(file))}\0${esm}\0${specifier}`
      const known = relatives.get(key)

      if (known) return known.file

      // TypeScript resolves the import itself when pawl can call it, rootDirs and all, in the import's
      // own mode: an ESM import it cannot follow under Node resolution, as `./helper` without its
      // extension, leads nowhere, and is not tried again as CommonJS.
      const resolved =
        ts === null
          ? relativeByRules(path, specifier, resolution(config), esm && options.kind === 'node16')
          : resolveModule(ts, options.options, path, specifier, esm)
      const found = resolved === undefined ? undefined : traversable(ctx, canonicalRoot, resolved)

      relatives.set(key, { file: found })

      return found
    },
    answers: new Map()
  }

  return ctx
}

/**
 * True when TypeScript reads an import as ESM, which matches `import` conditions, rather than
 * CommonJS, which matches `require`, as TypeScript 6 does. A `resolution-mode` attribute decides
 * first. An `import x = require()` or a `require()` is always CommonJS, under any resolution.
 * Bundler resolution reads an import or `import()` as ESM, unless `module` is `commonjs`. Under
 * Node resolution an `import()` is ESM, and any other import follows the file: `.mts` and `.mjs`
 * files are ESM, `.cts` and `.cjs` CommonJS, and any other file follows the nearest package.json
 * `type`.
 */
const isEsm = (ctx: Context, parsed: Parsed, file: string, usage: Usage): boolean =>
  esmFor(parsed, file, usage, ctx.packageType)

/** `isEsm` for a file's resolution, with the `type` of the package.json nearest to a folder. */
const esmFor = (
  { kind, commonjs }: Pick<Parsed, 'kind' | 'commonjs'>,
  file: string,
  usage: Usage,
  packageType: (dir: string) => unknown
): boolean => {
  if (usage === 'import-mode') return true
  if (usage === 'require-mode') return false
  if (usage === 'require') return false
  // A tsconfig `types` entry has no file: TypeScript resolves it as ESM under bundler
  // resolution only, and with require conditions under Node resolution.
  if (usage === 'automatic') return kind === 'bundler'
  if (kind === 'bundler') return !commonjs
  if (usage === 'dynamic') return true
  if (/\.m[jt]s$/.test(file)) return true
  if (/\.c[jt]s$/.test(file)) return false

  return packageType(dirname(file)) === 'module'
}

/** The `type` of the package.json nearest to a folder, read with no cache. */
const nearestPackageType = (dir: string): unknown => {
  for (let current = dir; ; current = dirname(current)) {
    const manifest = readJson<unknown>(join(current, 'package.json'))

    if (manifest !== undefined) return isRecord(manifest) ? manifest.type : undefined
    if (dirname(current) === current) return undefined
  }
}

/** A file that can hold JSX, whose text the scan of imports leaves out. */
const JSX_FILE = /\.[jt]sx$/

/** How one import in a file names a module, and the module it names. */
export interface ModuleImport {
  specifier: string
  /** Whether TypeScript reads it as ESM under the given options (see `importIsEsm`). */
  usage: Usage
  /** A `/// <reference types>` directive: a type reference, not a module. */
  typeReference?: boolean
}

/**
 * The module specifiers a file's text names, with how each names it (see `importsIn`), and the
 * paths its `/// <reference path>` directives name, as written. The scan both the unbuilt check
 * and other readers of a module graph share.
 */
export const fileImports = (text: string, path = ''): { modules: ModuleImport[]; references: string[] } => ({
  modules: importsIn(text, codeOf(text, { specifiersOnly: true, jsx: JSX_FILE.test(path) })),
  references: leadingDirectives(text).flatMap(directive => {
    const path = REFERENCE.test(directive) ? REFERENCE_PATH.exec(directive)?.[1] : undefined

    return path === undefined ? [] : [path]
  })
})

/**
 * True when TypeScript resolves an import in `file` as ESM under parsed compiler `options`, as the
 * unbuilt check decides it (see `isEsm`): for the resolution mode to pass to `resolveModuleName`.
 */
export const importIsEsm = (
  ts: ModeApi & { version?: unknown },
  options: unknown,
  file: string,
  usage: Usage
): boolean => {
  const major = Number.parseInt(typeof ts.version === 'string' ? ts.version : ASSUMED_TYPESCRIPT, 10)
  const module = isRecord(options) ? options.module : undefined

  return esmFor(
    { kind: parsedKind(ts, options, major), commonjs: module === enumValue(ts.ModuleKind, 'CommonJS', 1) },
    file,
    usage,
    nearestPackageType
  )
}

/** The conditions TypeScript matches in `exports` and `imports`, besides `types`. */
const conditionsFor = (resolution: Resolution, kind: ResolutionKind, esm: boolean): Set<string> =>
  new Set([esm ? 'import' : 'require', ...(kind === 'bundler' ? [] : ['node']), 'default', ...resolution.custom])

/** The workspace package a file is in: the longest package folder that holds it, or the root. */
const packageDirOf = (packages: readonly string[], file: string): string =>
  packages.filter(dir => file.startsWith(`${dir}/`)).sort((a, b) => b.length - a.length)[0] ?? ''

/** The projects the tsconfig references that are in a package's folder. */
const projectsIn = (ctx: Context, config: string, dir: string): ReferencedProject[] => {
  const folder = join(ctx.root, dir)

  return ctx.references(config).filter(project => {
    const below = toPosix(relative(folder, project.dir))

    return below === '' || (!below.startsWith('../') && below !== '..' && !isAbsolute(below))
  })
}

/**
 * True when pawl's own reading of TypeScript's rules finds a file for one import of a workspace
 * package: a source or declaration file that exists, or the source of a referenced project that
 * stands for a declaration file. The tsconfig's `paths` come first, by the whole specifier. Then
 * the package's `exports` entry for the subpath, matched with the conditions TypeScript uses for
 * the import (see `isEsm`), `node` unless bundler resolution, `default`, `types` and the
 * tsconfig's `customConditions`. A package without `exports`, or a consumer whose resolution
 * ignores them, is read through `types`, `typings` and `main` for itself, and by path for a
 * subpath. A JavaScript file counts only for an entry that declares no types.
 */
const resolvesByRules = (
  ctx: Context,
  workspace: Workspace,
  name: string,
  specifier: string,
  resolution: Resolution,
  kind: ResolutionKind,
  esm: boolean,
  projects: readonly ReferencedProject[]
): string | undefined => {
  const aliased = pathTargets(resolution.paths, specifier)
    .map(target => typesAt(resolve(resolution.pathsBase, target), resolution))
    .find(target => target !== undefined)

  if (aliased !== undefined) return aliased

  const { manifest } = workspace
  const subpath = subpathOf(name, specifier)
  const declared = declaresTypes(manifest, subpath, resolution.packageExports)
  const found = (target: string): string | undefined => {
    const path = toPosix(normalize(target))

    if (!inside(path)) return undefined

    const full = join(ctx.root, workspace.dir, path)

    return (
      typesAt(full, resolution) ??
      redirectedSource(full, projects) ??
      (declared ? undefined : javascriptAt(full, resolution))
    )
  }
  const first = (targets: readonly string[]): string | undefined =>
    targets.map(found).find(target => target !== undefined)

  const exports = exportsOf(manifest)

  // `resolvePackageJsonExports: false`, or the old resolution, reads a package as if it had no `exports`.
  if (!resolution.packageExports || exports === undefined) {
    const mapped = typesVersionsTargets(manifest, subpath, ctx.version)

    // Once a pattern matches, only its targets count. For the package itself, an ESM import under
    // Node resolution then falls back to its index, as TypeScript 6 does.
    if (mapped !== undefined)
      return first(mapped) ?? (subpath === '.' && kind === 'node16' && esm ? found('./index.js') : undefined)
    if (subpath !== '.') return found(subpath)

    return first(
      [manifest.types, manifest.typings, manifest.main, './index'].filter(
        (entry): entry is string => typeof entry === 'string'
      )
    )
  }

  const entry = exportEntry(exports, subpath)

  if (entry === undefined) return undefined

  const match = entry.match

  // Node accepts only `./` targets in `exports`; TypeScript passes over any other.
  return first(
    exportTargets(entry.value, conditionsFor(resolution, kind, esm), ctx.version)
      .filter(target => target.startsWith('./'))
      .map(target => (match === undefined ? target : target.replaceAll('*', match)))
  )
}

/** The file TypeScript's `resolveTypeReferenceDirective` finds for a type reference, or undefined. */
const resolveTypeReference = (
  ts: TypeScriptResolver,
  options: unknown,
  containingFile: string,
  name: string,
  esm: boolean
): string | undefined => {
  if (typeof ts.resolveTypeReferenceDirective !== 'function') return undefined

  try {
    const mode = esm ? enumValue(ts.ModuleKind, 'ESNext', 99) : enumValue(ts.ModuleKind, 'CommonJS', 1)
    const result: unknown = ts.resolveTypeReferenceDirective(
      name,
      containingFile,
      options,
      ts.sys,
      undefined,
      undefined,
      mode
    )
    const found =
      isRecord(result) && isRecord(result.resolvedTypeReferenceDirective)
        ? result.resolvedTypeReferenceDirective.resolvedFileName
        : undefined

    return typeof found === 'string' ? found : undefined
  } catch {
    return undefined
  }
}

/** The file TypeScript resolves `name` to from `containingFile`, or undefined when it does not. */
const resolveModule = (
  ts: TypeScriptResolver,
  options: unknown,
  containingFile: string,
  name: string,
  esm: boolean
): string | undefined => {
  try {
    const mode = esm ? enumValue(ts.ModuleKind, 'ESNext', 99) : enumValue(ts.ModuleKind, 'CommonJS', 1)
    const result = ts.resolveModuleName(name, containingFile, options, ts.sys, undefined, undefined, mode)
    const module = isRecord(result) && isRecord(result.resolvedModule) ? result.resolvedModule : undefined

    return typeof module?.resolvedFileName === 'string' ? module.resolvedFileName : undefined
  } catch {
    return undefined
  }
}

/** One copy of a workspace package an import can find: the workspace's own folder, or another. */
interface Copy {
  package: Workspace
  /** The workspace's own folder, as a pnpm or npm workspace link leads to. */
  own: boolean
}

/**
 * True when an import of a workspace package in a file can be a self-reference, which TypeScript
 * resolves through the package's own `exports` before it looks in node_modules: the nearest
 * package.json to the file is the package's own, the package has `exports`, and the file's
 * resolution reads them.
 */
const selfReference = (ctx: Context, file: string, workspace: Workspace): boolean => {
  if (exportsOf(workspace.manifest) === undefined) return false
  if (!ctx.resolution(ctx.config(join(ctx.root, file))).packageExports) return false

  for (let dir = toPosix(dirname(file)); ; dir = toPosix(dirname(dir))) {
    const folder = dir === '.' ? '' : dir

    if (ctx.manifest(folder) !== undefined) return folder === workspace.dir
    if (folder === '') return false
  }
}

/**
 * The copies of a workspace package an import in a file can find, in the order TypeScript tries
 * them: the package in each node_modules folder from the file's folder up, as a published version
 * an install put there or a link to the workspace folder. Empty when none is installed.
 */
const installedCopies = (ctx: Context, file: string, name: string, workspace: Workspace): Copy[] => {
  const own = canonicalPath(join(ctx.root, workspace.dir))

  return ctx.installedFolders(toPosix(dirname(file)), name).flatMap((folder): Copy[] => {
    if (canonicalPath(folder) === own) return [{ package: workspace, own: true }]

    const manifest = readJson<unknown>(join(folder, 'package.json'))

    return isRecord(manifest) ? [{ package: { dir: toPosix(relative(ctx.root, folder)), manifest }, own: false }] : []
  })
}

/**
 * True when one import of a workspace package finds what TypeScript reads its types from, as the
 * importing file sees it: under the tsconfig that owns the file (see `ownerConfig`), in the mode
 * TypeScript uses for the import (see `isEsm`). An import of what is not a type entry point, such
 * as a stylesheet or JSON file, with a bundler's query, such as `?url`, or ending in a slash,
 * always does. The project's TypeScript answers when pawl can call
 * it; it must find a source or declaration file, or JavaScript for an entry that declares no
 * types. Otherwise pawl's own reading of the rules does (see `resolvesByRules`). Either way, the
 * source of a project the tsconfig references stands for the declarations its build writes. Each
 * answer is kept per tsconfig, importing folder, mode and specifier.
 */
const resolves = (ctx: Context, file: string, specifier: string, usage: Usage, reference?: string): boolean =>
  resolution(ctx, file, specifier, usage, reference).ok

/**
 * True when an import of a workspace package fails in a way a build of that package can fix: it
 * resolves to nothing (see `resolves`) in the workspace's own folder, as a link to it leads to, and
 * the build would give it a file (see `buildFixes`). An import a separately installed copy fails,
 * such as a subpath that published version does not export, is that copy's, which no build changes.
 */
const buildWouldFix = (
  ctx: Context,
  file: string,
  { specifier, usage, reference }: Import,
  name: string,
  workspace: Workspace
): boolean =>
  !resolves(ctx, file, specifier, usage, reference) &&
  // Kept per import with the answer, so this reads it again from there.
  resolution(ctx, file, specifier, usage, reference).installedCopy !== true &&
  buildFixes(ctx, file, { specifier, usage }, name, workspace)

/**
 * Whether an import of a workspace package finds what TypeScript reads its types from (see
 * `resolves`), and the file it finds, absolute, when there is one.
 */
const resolution = (ctx: Context, file: string, specifier: string, usage: Usage, reference?: string): Answer => {
  const name = packageOf(specifier)
  const workspace = ctx.byName.get(name)

  // A query a bundler reads, as in Vite's `?url` or `?raw`, whose types come from the bundler's
  // own declarations, or a folder, as in a template that adds the file name after it.
  if (!workspace || specifier.includes('?') || specifier.endsWith('/')) return { ok: true }

  const subpath = subpathOf(name, specifier)

  if (!typeEntryPoint(workspace.manifest, subpath)) return { ok: true }

  const path = join(ctx.root, file)
  const config = ctx.config(path)
  const parsed = ctx.parsed(config)
  const { options, kind } = parsed
  const esm = isEsm(ctx, parsed, path, usage)
  // Per importing folder: node_modules, `#` imports and package.json lookups all start there.
  const key = `${config}\0${toPosix(dirname(file))}\0${esm}\0${specifier}\0${reference ?? ''}`
  const known = ctx.answers.get(key)

  if (known !== undefined) return known

  // The copies TypeScript tries, nearest first, as published versions an install put in
  // node_modules or links to the workspace folder: it reads the first that leads to types. Without
  // any, the workspace package itself, as for an import of a package from its own files.
  const installed = installedCopies(ctx, file, name, workspace)
  // A file of the package that names it by its own name reads it through its own `exports` first,
  // as TypeScript resolves a self-reference before node_modules, wherever an install put other copies.
  const self = selfReference(ctx, file, workspace) ? [{ package: workspace, own: true }] : []
  const copies =
    installed.length > 0
      ? [...self, ...installed.filter(copy => !(self.length > 0 && copy.own))]
      : [{ package: workspace, own: true }]
  // Unless the tsconfig turns the redirect off, a referenced project's source stands for its declarations.
  const projects =
    copies.some(copy => copy.own) && ctx.resolution(config).sourceRedirect ? projectsIn(ctx, config, workspace.dir) : []
  // A type reference is resolved without `paths`: only the selected package's own type entry counts.
  const rules = reference === undefined ? ctx.resolution(config) : { ...ctx.resolution(config), paths: {} }
  // TypeScript reads paths first, so the copies only decide an import that no `paths` target
  // resolves: a pattern that matches but leads to no file passes the import on to node_modules.
  // When every copy fails and none is the workspace's own folder, a build of it changes nothing.
  const fromCopy =
    !copies.some(copy => copy.own) &&
    !pathTargets(rules.paths, specifier).some(target => fileAt(resolve(rules.pathsBase, target), rules) !== undefined)
  const failed: Answer = fromCopy ? { ok: false, installedCopy: true } : { ok: false }
  const byRules = (): Answer => {
    for (const copy of copies) {
      const found = resolvesByRules(ctx, copy.package, name, specifier, rules, kind, esm, copy.own ? projects : [])

      if (found !== undefined) return { ok: true, file: found }
    }

    return failed
  }
  // The copy a file TypeScript found is in, whose package.json says whether it declares types.
  const holder = (found: string): Workspace => {
    const real = canonicalPath(found)

    return (
      copies.find(copy => real.startsWith(`${canonicalPath(join(ctx.root, copy.package.dir))}/`))?.package ?? workspace
    )
  }
  let answer: Answer

  if (ctx.ts === null) {
    answer = byRules()
  } else {
    const resolved =
      reference === undefined
        ? resolveModule(ctx.ts, options, path, specifier, esm)
        : resolveTypeReference(ctx.ts, options, path, reference, esm)
    const accepted =
      resolved !== undefined &&
      existsSync(resolved) &&
      // A source or declaration file, `.d.css.ts` too, which SOURCE matches as well.
      (SOURCE.test(resolved) ||
        (JAVASCRIPT.test(resolved)
          ? !declaresTypes(holder(resolved).manifest, subpath, ctx.resolution(config).packageExports)
          : true))

    // TypeScript finding nothing because it cannot find the package at all, as before an install
    // links it, is not something a build fixes: it reports that itself. Then the files on disk
    // decide. Where it does find the package, its answer stands, as does a referenced project's source.
    const reachable = ctx.installed(toPosix(dirname(file)), name) || pathTargets(rules.paths, specifier).length > 0

    if (accepted && resolved !== undefined) answer = { ok: true, file: resolved }
    else if (projects.length > 0 || !reachable) answer = byRules()
    else answer = failed
  }

  ctx.answers.set(key, answer)

  return answer
}

/** Script files that can import a package. */
const SCRIPT = /\.(?:[cm]?[jt]sx?|astro|vue|svelte)$/

/** The JavaScript and TypeScript files an import can lead type information through. */
const CODE = /\.[cm]?[jt]sx?$/

/** An engine whose type-aware rules read the types of workspace packages. */
export type TypedEngine = 'ESLint' | 'Oxlint'

/**
 * Which engine's files a scan starts from; the files the engines ignore, and the files the engine
 * lints without types, such as ESLint's own config files, which it does not start from but does
 * follow when a checked file imports them.
 */
export interface ScanOptions {
  engine?: TypedEngine
  ignored?: (file: string) => boolean
  untyped?: (file: string) => boolean
  /**
   * How the scan lists the project's files, as the check does under its policy (see
   * `policyListing`): under `gitignore: false` the engines check what the .gitignore lists, so the
   * scan starts from those files too.
   */
  listing?: ListOptions
}

/** No file ignored. */
const NONE = (): boolean => false

/**
 * The files each engine's type-aware rules lint, which are the ones whose imports need types:
 * TypeScript files for ESLint, as pawl gives typescript-eslint's project service only those, and
 * JavaScript too for Oxlint, as oxlint-tsgolint type-checks both. Neither reads the types of
 * the scripts in `.astro`, `.vue` or `.svelte` components.
 */
const TYPED_FILES: Readonly<Record<TypedEngine, RegExp>> = {
  ESLint: /\.(?:[cm]?ts|tsx)$/,
  Oxlint: CODE
}

/** The most files a scan of imports reads, following relative imports, before it gives up. */
export const IMPORT_SCAN_FILES = 2000

/** The most bytes a scan of imports reads before it gives up. */
export const IMPORT_SCAN_BYTES = 20 * 1024 * 1024

const DEFAULT_LIMITS: ScanLimits = { files: IMPORT_SCAN_FILES, bytes: IMPORT_SCAN_BYTES }

/**
 * The most script files the whole-repo scan reads before every package's exported subpaths must
 * resolve instead. It reads every script once, so a medium monorepo stays under it.
 */
export const WORKSPACE_SCAN_FILES = 20_000

/** The most bytes the whole-repo scan reads before it falls back the same way. */
export const WORKSPACE_SCAN_BYTES = 200 * 1024 * 1024

const WORKSPACE_LIMITS: ScanLimits = { files: WORKSPACE_SCAN_FILES, bytes: WORKSPACE_SCAN_BYTES }

/**
 * A module specifier an import, export, `import()` or `require()` names in quotes, with the word
 * before it and the quote. Linear: the whitespace before an optional parenthesis and after it are
 * separate runs.
 */
const SPECIFIER = /\b(from|import|require)\s*(\(\s*)?(["'`])([^"'`\n]+)["'`]/g

/** A JSX file, into which TypeScript imports a JSX runtime under the automatic runtime. */
const JSX_SOURCE = /\.[jt]sx$/

/** A `jsxImportSource` or `jsxRuntime` pragma in a file's leading comments, with its value. */
const JSX_PRAGMA = /@(jsxImportSource|jsxRuntime)[ \t]+([^\s*]+)/g

/**
 * The JSX runtime module TypeScript imports into a JSX file by itself, as its
 * `getJSXImplicitImportBase` picks it: the `@jsxImportSource` pragma of the file's leading
 * comments, else the tsconfig's `jsxImportSource`, else `react`, with `/jsx-dev-runtime` under
 * `jsx: react-jsxdev` and `/jsx-runtime` otherwise. Only under `jsx: react-jsx` or `react-jsxdev`,
 * a `jsxImportSource` option or pragma, or an `@jsxRuntime automatic` pragma; never under
 * `@jsxRuntime classic`. Every `.tsx` and `.jsx` file counts, as one without JSX is rare and
 * leaving out one with JSX would miss the import. Undefined for any other file.
 */
const jsxRuntime = (resolution: Resolution, file: string, text: string): string | undefined => {
  if (!JSX_SOURCE.test(file)) return undefined

  const pragmas = new Map<string, string>()

  for (const comment of leadingComments(text))
    for (const [, name, value] of comment.matchAll(JSX_PRAGMA))
      if (name !== undefined && value !== undefined) pragmas.set(name, value)

  const runtime = pragmas.get('jsxRuntime')
  const source = pragmas.get('jsxImportSource')
  const automatic =
    resolution.jsx === 'react-jsx' ||
    resolution.jsx === 'react-jsxdev' ||
    resolution.jsxImportSource !== undefined ||
    source !== undefined ||
    runtime === 'automatic'

  if (runtime === 'classic' || !automatic) return undefined

  return `${source ?? resolution.jsxImportSource ?? 'react'}/${resolution.jsx === 'react-jsxdev' ? 'jsx-dev-runtime' : 'jsx-runtime'}`
}

/**
 * The file TypeScript resolves a tsconfig's `types` entries from, in the tsconfig's folder: its
 * `inferredTypesContainingFile`, which need not exist.
 */
const INFERRED_TYPES_FILE = '__inferred type names__.ts'

/** A triple-slash reference directive, with its attributes. Linear: one class to the line's end. */
const REFERENCE = /^\/\/\/[ \t]*<reference\b([^\n>]*)/

/**
 * The `///` comments of a file's leading trivia, the only place TypeScript reads reference
 * directives: from the start, past a `#!` line, whitespace, line comments and block comments, up
 * to the first token of code. A single linear pass that stops there.
 */
const leadingDirectives = (text: string): string[] => leadingComments(text).filter(comment => comment.startsWith('///'))

/**
 * The comments of a file's leading trivia, line and block alike, as written: from the start, past a
 * `#!` line and whitespace, up to the first token of code. A single linear pass that stops there.
 */
const leadingComments = (text: string): string[] => {
  const comments: string[] = []
  let index = text.startsWith('\uFEFF') ? 1 : 0

  if (text.startsWith('#!', index)) {
    const end = text.indexOf('\n', index)

    index = end === -1 ? text.length : end
  }

  while (index < text.length) {
    const char = text[index] ?? ''

    if (/\s/.test(char)) {
      index++
    } else if (text.startsWith('//', index)) {
      const end = text.indexOf('\n', index)
      const to = end === -1 ? text.length : end

      comments.push(text.slice(index, to))

      index = to
    } else if (text.startsWith('/*', index)) {
      const end = text.indexOf('*/', index + 2)
      const to = end === -1 ? text.length : end + 2

      comments.push(text.slice(index, to))
      index = to
    } else {
      break
    }
  }

  return comments
}

/** The package a reference directive names in `types="..."`. */
const REFERENCE_TYPES = /\btypes\s*=\s*["']([^"'\n]+)["']/

/** The file a reference directive names in `path="..."`. */
const REFERENCE_PATH = /\bpath\s*=\s*["']([^"'\n]+)["']/

/**
 * The files the `/// <reference path>` directives of a file's leading comments include, relative
 * to the root, as TypeScript takes them: the path as written, from the file's folder, else with
 * TypeScript's extensions when it has none. Each is a local dependency, as a relative import is.
 */
const referencedPaths = (root: string, file: string, text: string): string[] =>
  leadingDirectives(text).flatMap(directive => {
    const path = REFERENCE.test(directive) ? REFERENCE_PATH.exec(directive)?.[1] : undefined

    if (path === undefined) return []

    const written = resolve(root, dirname(file), path)
    const found = isFile(written) ? written : fileAt(written)
    const local = found === undefined ? undefined : toPosix(relative(root, found))

    return local === undefined || local.startsWith('../') || isAbsolute(local) ? [] : [local]
  })

/** A `resolution-mode` attribute, in an import's `with { ... }` or a reference directive. */
const RESOLUTION_MODE = /resolution-mode["']?\s*[:=]\s*["'](import|require)["']/

/** Another import or statement before a `resolution-mode`, which means it is not this import's. */
const NEXT_STATEMENT = /;|\b(?:import|export|require|from)\b/

/** How far after an import pawl looks for its `resolution-mode` attribute. */
const ATTRIBUTE_WINDOW = 160

/** The usage a `resolution-mode` attribute's value stands for. */
const MODES: Readonly<Record<string, Usage>> = { import: 'import-mode', require: 'require-mode' }

/** The `resolution-mode` an import sets right after its specifier, if any. */
const modeAfter = (text: string, end: number): Usage | undefined => {
  const window = text.slice(end, end + ATTRIBUTE_WINDOW)
  const mode = RESOLUTION_MODE.exec(window)

  if (!mode || NEXT_STATEMENT.test(window.slice(0, mode.index))) return undefined

  return MODES[mode[1] ?? '']
}

/**
 * The modules the imports, exports, `import()` calls, `require()` calls and `/// <reference
 * types>` directives of a file name, with how each names it. `code` is the file's text as
 * `codeOf` gives it, without comments; the reference directives are read from the leading
 * comments of `text` (see `leadingDirectives`). A plain
 * search, not a parse: a quoted import in a string also counts. A template literal counts only as
 * what `import(` or `require(` takes, and only without a `${}` part.
 */
/**
 * True when the word a match starts with is a property, after a `.` or `?.`, not a keyword or a
 * call of `require`: a spread's `...` is none.
 */
const isMember = (code: string, at: number): boolean => {
  let index = at - 1

  // Back over the whitespace before the word; `code` has its comments blanked already. Each run is
  // read once, as it lies between two matches.
  while (index >= 0 && /\s/.test(code[index] ?? '')) index--

  return code[index] === '.' && code[index - 1] !== '.'
}

const importsIn = (text: string, code: string): Import[] => {
  const found: Import[] = []

  for (const match of code.matchAll(SPECIFIER)) {
    const specifier = match[4] ?? ''

    if (match[3] === '`' && (!match[2] || specifier.includes('${'))) continue
    // A method or property of that name, as `registry.import('x')`, `mock?.require('x')` or
    // `Array.from('x')`, names no module.
    if (isMember(code, match.index)) continue

    let usage: Usage = 'static'

    if (match[1] === 'require') usage = 'require'
    else if (match[1] === 'import' && match[2]) usage = 'dynamic'

    found.push({ specifier, usage: modeAfter(code, match.index + match[0].length) ?? usage })
  }

  for (const directive of leadingDirectives(text)) {
    const match = REFERENCE.exec(directive)

    if (!match) continue

    const attributes = match[1] ?? ''
    const specifier = REFERENCE_TYPES.exec(attributes)?.[1]
    const mode = RESOLUTION_MODE.exec(attributes)?.[1]

    if (specifier !== undefined)
      found.push({
        specifier,
        usage: (mode === undefined ? undefined : MODES[mode]) ?? 'static',
        typeReference: true
      })
  }

  return found
}

/** The package a bare specifier names: `@scope/name` or `name`, without a subpath. */
const packageOf = (specifier: string): string => {
  const parts = specifier.split('/')

  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : (parts[0] ?? specifier)
}

/** The names a package.json lists under some of its dependency fields. */
const namesIn = (manifest: unknown, fields: readonly string[]): string[] => {
  if (!isRecord(manifest)) return []

  return fields.flatMap(field => {
    const entries = manifest[field]

    return isRecord(entries) ? Object.keys(entries) : []
  })
}

const RUNTIME_FIELDS = ['dependencies', 'peerDependencies', 'optionalDependencies']

/** The dependencies a published package's declarations can import: not `devDependencies`. */
const runtimeDependencyNames = (manifest: unknown): string[] => namesIn(manifest, RUNTIME_FIELDS)

/** Every dependency a package.json names, of every kind. */
const dependencyNames = (manifest: unknown): string[] => namesIn(manifest, [...RUNTIME_FIELDS, 'devDependencies'])

/**
 * True when a file imports a workspace package as a consumer of it: the package the file is in,
 * or the root for a file outside every package, declares it; the file is in that package itself;
 * Node finds it from the file's folder, as after npm or Yarn hoist it to the root; or the file's
 * tsconfig maps the specifier with `paths`. An import of a package the file can find none of
 * these ways is not one a build fixes, and TypeScript reports it itself.
 */
const consumes = (ctx: Context, file: string, workspace: Workspace, specifier: string): boolean => {
  const own = packageDirOf(ctx.packages, file)
  const name = workspace.manifest.name

  return (
    workspace.dir === own ||
    (typeof name === 'string' &&
      (dependencyNames(ctx.manifest(own)).includes(name) || ctx.installed(toPosix(dirname(file)), name))) ||
    pathTargets(ctx.resolution(ctx.config(join(ctx.root, file))).paths, specifier).length > 0
  )
}

/** The type files a workspace package declares, or implies next to `main`, that do not exist. */
const missingTypes = (ctx: Context, workspace: Workspace): string[] =>
  expectedTypes(workspace.manifest).filter(entry => inside(entry) && !existsSync(join(ctx.root, workspace.dir, entry)))

/**
 * True when a build of a package would fix an import of it that resolves to nothing: a type file
 * it declares, or implies next to `main`, is missing, its `exports` lead what the import names to
 * a file, as a `./*` pattern does, or, without `exports`, its `typesVersions` map it. An import of
 * what it does not export, or exports as `null`, or of a subpath of a package without `exports`
 * whose types are all there, is not something a build is known to fix, and TypeScript reports it
 * itself.
 */
const buildFixes = (
  ctx: Context,
  file: string,
  { specifier, usage }: Import,
  name: string,
  workspace: Workspace
): boolean => {
  const { manifest } = workspace
  const exports = exportsOf(manifest)
  const subpath = subpathOf(name, specifier)
  const path = join(ctx.root, file)
  const config = ctx.config(path)
  const resolution = ctx.resolution(config)

  // A subpath the package does not export to this import, or exports as null, no build makes
  // available, whatever declaration of another entry it is missing.
  if (resolution.packageExports && exports !== undefined) {
    const entry = exportEntry(exports, subpath)
    const parsed = ctx.parsed(config)
    const conditions = conditionsFor(resolution, parsed.kind, isEsm(ctx, parsed, path, usage))

    if (entry === undefined || exportOutcome(entry.value, conditions, ctx.version) !== 'target') return false
  }

  if (missingTypes(ctx, workspace).length > 0) return true

  if (exports === undefined) return typesVersionsTargets(manifest, subpath, ctx.version) !== undefined

  const entry = exportEntry(exports, subpath)

  return entry !== undefined && exportLeaves(entry.value).length > 0
}

/** One unbuilt package, with the specifiers of it that fail, sorted. */
const unbuiltEntry = (ctx: Context, name: string, specifiers: Iterable<string>): UnbuiltPackage[] => {
  const workspace = ctx.byName.get(name)

  if (!workspace) return []

  return [{ name, dir: workspace.dir, missing: missingTypes(ctx, workspace), specifiers: [...specifiers].sort() }]
}

/** The script files of the repo pawl scans for imports: not in node_modules. */
const scriptFiles = (ctx: Context): string[] =>
  ctx.files().filter(file => SCRIPT.test(file) && !file.split('/').includes('node_modules'))

/** A file's text and its code without comments (see `codeOf`), or undefined when it cannot be read. */
const readCode = (ctx: Context, file: string): { text: string; code: string } | undefined => {
  try {
    const text = readFileSync(join(ctx.root, file), 'utf8')

    return { text, code: codeOf(text, { specifiersOnly: true, jsx: JSX_FILE.test(file) }) }
  } catch {
    return undefined
  }
}

/**
 * The file pawl's own reading of TypeScript's rules finds for a relative import: the file next to
 * the importing one, in TypeScript's order (see `candidatesOf`), else, under `rootDirs`, the same
 * path below each other root, in their order, from the root that holds the importing file's
 * location, the longest when several do. Absolute. Undefined when there is none, as for an ESM
 * import under Node resolution of a path without a script extension, which TypeScript does not complete.
 */
const relativeByRules = (
  path: string,
  specifier: string,
  resolution: Resolution,
  esmUnderNode: boolean
): string | undefined => {
  // Node's ESM resolution completes no path: it needs the extension, and reads no folder's index.
  if (esmUnderNode && WRITTEN.exec(specifier) === null) return undefined

  const { rootDirs } = resolution
  const candidate = resolve(dirname(path), specifier)
  const found = fileAt(candidate, resolution)

  if (found !== undefined || rootDirs.length === 0) return found

  const holder = rootDirs
    .filter(root => candidate.startsWith(`${root}${sep}`) || candidate.startsWith(`${root}/`))
    .sort((a, b) => b.length - a.length)[0]

  if (holder === undefined) return undefined

  const below = candidate.slice(holder.length + 1)

  return rootDirs
    .filter(root => root !== holder)
    .map(root => fileAt(join(root, below), resolution))
    .find(next => next !== undefined)
}

/**
 * The file a tsconfig `paths` entry maps an import of a workspace package to: TypeScript reads
 * `paths` before `node_modules`, so such an import is one of that file, inside the package or
 * not, and the package's own entry points are never read. Undefined when no entry maps it or none
 * of its targets exists.
 */
const pathsFile = (ctx: Context, file: string, specifier: string): string | undefined => {
  const resolution = ctx.resolution(ctx.config(join(ctx.root, file)))

  const aliased = pathTargets(resolution.paths, specifier)
    .map(path => fileAt(resolve(resolution.pathsBase, path), resolution))
    .find(found => found !== undefined)

  // Then `baseUrl`, which TypeScript also reads before node_modules.
  return aliased ?? baseUrlFile(resolution, specifier)
}

/** The file TypeScript finds for a bare name below the tsconfig's `baseUrl`, when one is set. */
const baseUrlFile = (resolution: Resolution, specifier: string): string | undefined =>
  resolution.baseUrl === undefined ? undefined : fileAt(join(resolution.baseUrl, specifier), resolution)

/** The type roots of a tsconfig: its `typeRoots`, else each `node_modules/@types` from its folder up. */
const typeRootsOf = (config: string, resolution: Resolution): string[] =>
  resolution.typeRoots ?? ancestors(dirname(config)).map(dir => join(dir, 'node_modules', '@types'))

/**
 * The type packages a tsconfig loads into every file, as TypeScript's
 * `getAutomaticTypeDirectiveNames` lists them: its `types`, with `*` for every package in the type
 * roots. Without `types`, TypeScript 6 and later load none, and TypeScript 5 every package in the
 * type roots. A package in a type root is a folder whose name does not start with a dot and whose
 * package.json does not set `typings` to null.
 */
const typeDirectives = (ctx: Context, config: string): string[] => {
  const resolution = ctx.resolution(config)

  return typeDirectiveNames(resolution.types, typeRootsOf(config, resolution), ctx.major)
}

/**
 * The type packages a program loads by itself, for its `types` option, its type roots and the
 * TypeScript major it runs on (see `typeDirectives`): shared with the default project's walk.
 */
export const typeDirectiveNames = (
  types: readonly string[] | undefined,
  roots: readonly string[],
  major: number
): string[] => {
  const listed = types ?? (major >= 6 ? [] : ['*'])

  if (!listed.includes('*')) return [...listed]

  const found = roots.flatMap(root => {
    let entries: Dirent[]

    try {
      entries = readdirSync(root, { withFileTypes: true })
    } catch {
      return []
    }

    return entries
      .filter(entry => (entry.isDirectory() || entry.isSymbolicLink()) && !entry.name.startsWith('.'))
      .filter(entry => {
        const manifest = readJson<unknown>(join(root, entry.name, 'package.json'))

        return !(isRecord(manifest) && manifest.typings === null)
      })
      .map(entry => entry.name)
  })

  return [...new Set(listed.flatMap(entry => (entry === '*' ? found : [entry])))]
}

/** The `@types` package name TypeScript looks for a type reference under: `@scope/name` as `scope__name`. */
const typesPackageName = (name: string): string =>
  `@types/${name.startsWith('@') ? name.slice(1).replace('/', '__') : name}`

/**
 * The package a type reference, a `/// <reference types>` directive or a tsconfig `types` entry,
 * selects, as TypeScript's `resolveTypeReferenceDirective` does. With the project's TypeScript, its
 * answer: the workspace package that holds the file it finds, or, when it finds none, the one pawl
 * would select. Pawl's own reading: the `@types` package in a type root (the tsconfig's
 * `typeRoots`, else each `node_modules/@types` from the tsconfig's folder up), then the name
 * itself. The name of a workspace package, or undefined when the reference selects none in the
 * workspace, as an external `@types` package.
 */
const typeReferencePackage = (
  ctx: Context,
  file: string,
  name: string,
  usage: Usage
): { name: string } | { file: string } | undefined => {
  const canonicalRoot = canonicalPath(ctx.root)
  // A workspace package by name, or a file outside every one, as a local type package is.
  const selection = (workspaceName: string | undefined, path: string | undefined) => {
    if (workspaceName !== undefined) return { name: workspaceName }

    // An installed declaration counts too when it can lead to a workspace package (see `traversable`).
    const local = path === undefined ? undefined : traversable(ctx, canonicalRoot, path)

    return local === undefined ? undefined : { file: local }
  }
  const path = join(ctx.root, file)
  const config = ctx.config(path)
  const resolution = ctx.resolution(config)
  const typesName = typesPackageName(name)
  const folder = typesName.slice('@types/'.length)
  // The workspace package whose folder holds a file or is a folder, by their canonical paths.
  const holding = (path: string, exact: boolean): string | undefined => {
    const real = canonicalPath(path)

    for (const [workspaceName, workspace] of ctx.byName) {
      const dir = canonicalPath(join(ctx.root, workspace.dir))

      if (real === dir || (!exact && real.startsWith(`${dir}/`))) return workspaceName
    }

    return undefined
  }
  const parsed = ctx.parsed(config)
  const resolved =
    ctx.ts === null
      ? undefined
      : resolveTypeReference(ctx.ts, parsed.options, path, name, isEsm(ctx, parsed, path, usage))

  // TypeScript found it: the package that holds the file, else that file. Else pawl's own reading selects one.
  if (resolved !== undefined) return selection(holding(resolved, false), resolved)

  const roots = typeRootsOf(config, resolution)

  for (const root of roots) {
    const candidate = join(root, folder)

    if (!existsSync(candidate)) continue

    // A type root in the repo holds the package itself; one in node_modules links to it. A local
    // type package that is no workspace package is read through its own entry, as a folder is.
    return selection(
      holding(candidate, true) ?? (ctx.byName.has(typesName) ? typesName : undefined),
      fileAt(candidate, resolution)
    )
  }

  // Then the name itself, as a package, and its `@types` package by name.
  const named = [name, typesName].find(candidate => ctx.byName.has(candidate))

  return named === undefined ? undefined : { name: named }
}

/** What a traversal has read so far, shared with what reads after it, against its limits. */
interface Budget {
  reads: number
  bytes: number
}

/**
 * Read a file within a traversal's limits: its text and code, undefined when it cannot be read,
 * or false past the limits.
 */
const readWithin = (
  ctx: Context,
  file: string,
  limits: ScanLimits,
  budget: Budget
): { text: string; code: string } | undefined | false => {
  if (budget.reads++ >= limits.files) return false

  const read = readCode(ctx, file)

  if (read === undefined) return undefined

  budget.bytes += read.text.length

  return budget.bytes > limits.bytes ? false : read
}

/**
 * The traversal both scans share, so they read the same files the same way: from `roots`, every
 * file their relative imports, tsconfig `paths` aliases and `#` subpath imports lead to, as
 * `aliasFollower` places them, ignored or not, each read once. Each import of a workspace package
 * goes to `visit`, in a file that consumes it (see `consumes`). `capped` past `limits`; `unknown`
 * at a bare specifier pawl cannot place, when `strict` asks for that, else such a specifier is
 * passed over.
 */
const traverse = (
  ctx: Context,
  roots: readonly string[],
  limits: ScanLimits,
  budget: Budget,
  strict: boolean,
  visit: (file: string, found: Import, name: string, workspace: Workspace) => void
): 'done' | 'capped' | 'unknown' => {
  const follow = aliasFollower(ctx)
  const canonicalRoot = canonicalPath(ctx.root)
  // The tsconfigs whose `types` the traversal has counted: once each, from the first file under it.
  const typed = new Set<string>()
  // Each root starts the program of its own tsconfig, which every file it leads to is read in: a
  // file two programs reach is read once for each.
  const queue = roots.map(file => ({ file, program: ctx.owner(join(ctx.root, file)) }))
  const seen = new Set(queue.map(({ file, program }) => `${program}\0${file}`))
  const outer = ctx.program

  // A for-of loop also reaches the files pushed while it runs.
  for (const { file, program } of queue) {
    ctx.program = program

    const read = readWithin(ctx, file, limits, budget)

    if (read === false) {
      ctx.program = outer

      return 'capped'
    }
    if (read === undefined) continue

    const followed: (string | undefined)[] = referencedPaths(ctx.root, file, read.text)

    const config = ctx.config(join(ctx.root, file))
    // A package a tsconfig's `types` lists is loaded into each of its files, as a reference directive is.
    const loaded: Import[] = typed.has(config)
      ? []
      : typeDirectives(ctx, config).map(specifier => ({ specifier, usage: 'automatic', typeReference: true }))

    typed.add(config)

    // TypeScript resolves a tsconfig `types` entry from the tsconfig's folder, as if a file there named
    // it, not from the file it is loaded into; a reference directive or an import from its own file.
    const inferred = toPosix(relative(ctx.root, join(dirname(config), INFERRED_TYPES_FILE)))

    const runtime = jsxRuntime(ctx.resolution(config), file, read.text)
    const injected: Import[] = runtime === undefined ? [] : [{ specifier: runtime, usage: 'static', implicit: true }]

    for (const written of [...importsIn(read.text, read.code), ...loaded, ...injected]) {
      const from = written.usage === 'automatic' ? inferred : file
      // A `#` import the package.json maps to a package, as `"#core": "@a/core"`, imports that package.
      const mapped = written.specifier.startsWith('#') ? importsPackage(ctx, file, written) : undefined
      // A type reference names the package TypeScript selects for it, as `@types/custom` for `custom`.
      const selected =
        written.typeReference === true ? typeReferencePackage(ctx, from, written.specifier, written.usage) : undefined

      if (written.typeReference === true && selected === undefined) continue

      // A local type package, as `types/custom/index.d.ts`: its declaration is read, ignored or not.
      if (selected !== undefined && 'file' in selected) {
        followed.push(selected.file)

        continue
      }

      const found: Import =
        written.typeReference === true && selected !== undefined
          ? { ...written, specifier: selected.name, reference: written.specifier }
          : { ...written, specifier: mapped ?? written.specifier }
      const { specifier, usage, reference } = found

      // A relative import leads to the file TypeScript resolves it to, followed like any other.
      // Only module specifiers count: a quoted path in a string is no import.
      if (specifier.startsWith('.') || specifier.startsWith('/')) {
        const next = ctx.relative(file, specifier, usage)

        if (next !== undefined && CODE.test(next)) followed.push(next)

        continue
      }

      const name = packageOf(specifier)
      const workspace = ctx.byName.get(name)

      if (workspace) {
        // TypeScript reads paths first: an alias with the package's name is the file it maps to,
        // read in place of the package, which then needs no build, and followed like any other.
        // A type reference never goes through paths.
        const local = reference === undefined ? pathsFile(ctx, from, specifier) : undefined

        if (local !== undefined) followed.push(repoFile(canonicalRoot, local))
        else if (consumes(ctx, from, workspace, specifier)) {
          visit(from, found, name, workspace)

          // An import that resolves to a file in the repo, a source file or a built declaration,
          // reads that file, and what it re-exports: it is followed like a relative import, ignored
          // or not, as is the declaration of an installed copy that can lead on (see `traversable`).
          const target = resolution(ctx, from, specifier, usage, reference).file

          if (target !== undefined) followed.push(traversable(ctx, canonicalRoot, target))
        }

        continue
      }

      // A bare specifier can be a tsconfig paths alias for a file in the repo, such as `@/helper`.
      const next = follow(file, specifier, usage)

      // Pawl cannot tell where it leads, so it may reach any of them. A JSX runtime TypeScript
      // injects is the JSX library's, which pawl only follows when it can place it.
      if (next === false && strict && found.implicit !== true) {
        ctx.program = outer

        return 'unknown'
      }

      if (next !== false) followed.push(next)
    }

    for (const next of followed)
      if (next !== undefined && CODE.test(next) && !seen.has(`${program}\0${next}`)) {
        seen.add(`${program}\0${next}`)
        queue.push({ file: next, program })
      }
  }

  ctx.program = outer

  return 'done'
}

/**
 * The whole-repo scan: the imports of workspace packages in every file `engine`'s type-aware rules
 * lint (see `TYPED_FILES`) that the engines do not ignore, and in the JavaScript and TypeScript
 * files their local imports lead to, ignored or not (see `traverse`).
 */
const fullScan = (
  ctx: Context,
  limits: ScanLimits,
  engine: TypedEngine,
  ignored: (file: string) => boolean
): UnbuiltPackage[] => {
  if (ctx.byName.size === 0) return []

  // An ignored file is never linted, but one a linted file imports is read for its types.
  const roots = scriptFiles(ctx).filter(file => TYPED_FILES[engine].test(file) && !ignored(file))
  // The imports to resolve: each import of a workspace package in a script that consumes it.
  // With the program each was read in, which resolves it.
  const imports: (Import & { file: string; program?: string | undefined })[] = []
  const capped =
    roots.length > limits.files ||
    traverse(ctx, roots, limits, { reads: 0, bytes: 0 }, false, (file, found) =>
      imports.push({ ...found, file, program: ctx.program })
    ) === 'capped'

  // Too much to read: every subpath each package exports by name, for each package that declares it.
  if (capped) {
    imports.length = 0

    for (const consumer of ['', ...ctx.packages])
      for (const name of new Set(dependencyNames(ctx.manifest(consumer))))
        if (ctx.byName.get(name)?.dir !== consumer)
          for (const subpath of exportedSubpaths(ctx.byName.get(name)?.manifest))
            imports.push({
              file: join(consumer, '__pawl_resolve__.ts'),
              specifier: specifierOf(name, subpath),
              usage: 'static'
            })
  }

  const failing = new Map<string, Set<string>>()

  for (const imported of imports) {
    const { file, specifier, program } = imported
    const name = packageOf(specifier)
    const workspace = ctx.byName.get(name)

    ctx.program = program

    if (workspace && buildWouldFix(ctx, file, imported, name, workspace))
      failing.set(name, (failing.get(name) ?? new Set()).add(specifier))
  }

  ctx.program = undefined

  return [...failing.keys()].sort().flatMap(name => unbuiltEntry(ctx, name, failing.get(name) ?? []))
}

/**
 * The workspace packages that a script in the repo imports,
 * and that an import of them cannot resolve until they are built. `packages` are the package
 * folders relative to the root. It is decided per imported entry point: every import of a
 * workspace package in the repo's scripts is resolved as the importing file sees it (see
 * `resolves`), when the file's package declares it, the file is in that package itself, or Node
 * finds it from the file, as after npm or Yarn hoist it. A package is unbuilt when one of them
 * finds nothing and a build would fix that (see `buildFixes`). An entry point nothing imports
 * does not count, nor one that is not a type entry point, such as a stylesheet. Past `limits` of
 * files or bytes read, by default `WORKSPACE_SCAN_FILES` and `WORKSPACE_SCAN_BYTES`, every
 * subpath each package exports by name must resolve for each package that declares it instead.
 * The message lists the specifiers that fail and the type files that are missing.
 */
export const unbuiltWorkspacePackages = (
  root: string,
  packages: readonly string[],
  // Not public: a test passes null to use pawl's own reading of the rules instead of TypeScript.
  typescript: TypeScriptResolver | null = projectTypeScript(root, packages) ?? null,
  limits: ScanLimits = WORKSPACE_LIMITS,
  options: ScanOptions = {}
): UnbuiltPackage[] => {
  const { engine = 'ESLint', ignored = NONE, untyped = NONE } = options

  return fullScan(
    context(root, packages, typescript, options.listing),
    limits,
    engine,
    file => ignored(file) || untyped(file)
  )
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

/**
 * One line per package, for a setup problem: the type files that are missing, then the imports
 * that resolve to nothing, as in `@acme/core (packages/core: dist/index.d.ts; imports @acme/core/extra)`.
 */
export const describeUnbuilt = (unbuilt: readonly UnbuiltPackage[]): string =>
  unbuilt
    .map(({ name, dir, missing, specifiers }) => {
      const parts = [
        ...(missing.length > 0 ? [missing.join(', ')] : []),
        ...(specifiers.length > 0 ? [`imports ${specifiers.join(', ')}`] : [])
      ]

      return `${name} (${dir}: ${parts.join('; ')})`
    })
    .join(', ')

/** A Node built-in module, with or without `node:`. */
const isBuiltin = (specifier: string): boolean =>
  specifier.startsWith('node:') || builtinModules.includes(packageOf(specifier))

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

/** The folder of a package Node finds from a folder, absolute: in a node_modules folder from there up. */
const nodeModulesFolder = (dir: string, name: string): string | undefined => {
  for (let current = dir; ; current = dirname(current)) {
    const folder = join(current, 'node_modules', name)

    if (existsSync(join(folder, 'package.json'))) return folder
    if (dirname(current) === current) return undefined
  }
}

/**
 * The folder of the installed package a file is in: the nearest folder above it with a package.json
 * that names a package, without leaving the node_modules folder it is in. Undefined when none.
 */
const installedPackageOf = (file: string): string | undefined => {
  for (let dir = dirname(file); dirname(dir) !== dir && basename(dir) !== 'node_modules'; dir = dirname(dir)) {
    const manifest = readJson<unknown>(join(dir, 'package.json'))

    if (isRecord(manifest) && typeof manifest.name === 'string') return dir
  }

  return undefined
}

/**
 * A file a traversal reads, as a path from the root: a file in the repo (see `repoFile`), or the
 * declaration file of an installed package, in node_modules or outside the root, when that package
 * can lead to a workspace package (see `Context.dependencyReaches`). TypeScript reads what such a
 * declaration imports, so an unbuilt workspace package it re-exports reaches the file that imports
 * it. Other installed files are left out: no workspace package is behind them.
 */
const traversable = (ctx: Context, canonicalRoot: string, path: string): string | undefined => {
  const local = repoFile(canonicalRoot, path)

  if (local !== undefined || !DECLARATION.test(path)) return local

  const real = canonicalPath(path)
  const folder = installedPackageOf(real)

  return folder !== undefined && ctx.dependencyReaches(folder) ? toPosix(relative(canonicalRoot, real)) : undefined
}

/** True for a path a traversal reads from an installed package, not from the repo's own files. */
const isInstalledFile = (file: string): boolean => file.startsWith('../') || file.split('/').includes('node_modules')

/**
 * The declaration file of an installed package that is no workspace package, as pawl's own reading
 * of TypeScript's rules finds it from a file (see `resolvesByRules`), and else that of its `@types`
 * package, as a path from the root (see `traversable`). Only for a package that can lead to a
 * workspace package; undefined for any other, and when there is none.
 */
const installedDeclaration = (
  ctx: Context,
  file: string,
  specifier: string,
  usage: Usage,
  canonicalRoot: string
): string | undefined => {
  const path = join(ctx.root, file)
  const config = ctx.config(path)
  const parsed = ctx.parsed(config)
  const esm = isEsm(ctx, parsed, path, usage)
  const name = packageOf(specifier)

  for (const candidate of [name, typesPackageName(name)]) {
    const folder = nodeModulesFolder(dirname(path), candidate)

    if (folder === undefined || !ctx.dependencyReaches(canonicalPath(folder))) continue

    const manifest = readJson<unknown>(join(folder, 'package.json'))

    if (!isRecord(manifest)) continue

    const installed = { dir: toPosix(relative(ctx.root, folder)), manifest }
    const named = `${candidate}${specifier.slice(name.length)}`
    const found = resolvesByRules(ctx, installed, candidate, named, ctx.resolution(config), parsed.kind, esm, [])
    const declaration = found === undefined ? undefined : traversable(ctx, canonicalRoot, found)

    if (declaration !== undefined) return declaration
  }

  return undefined
}

/** A specifier with a scheme, such as `astro:content`, `virtual:pwa` or `bun:test`: a module a tool provides. */
const SCHEME = /^[a-z][a-z\d+.-]*:/i

/** A name npm accepts for a package, with or without a scope. Anything else, such as `$app` or `~icons`, is an alias. */
const PACKAGE_NAME = /^(?:@[a-z\d-][a-z\d._-]*\/)?[a-z\d-][a-z\d._-]*$/

/**
 * The `imports` entry of the package.json nearest to a file for a `#` specifier, with the folder
 * of that package.json, relative to the root. Undefined when the nearest one maps none.
 */
const importsEntry = (
  ctx: Context,
  file: string,
  specifier: string
): { folder: string; entry: { value: unknown; match?: string } } | undefined => {
  for (let dir = toPosix(dirname(file)); ; dir = toPosix(dirname(dir))) {
    const folder = dir === '.' ? '' : dir
    const manifest = ctx.manifest(folder)

    if (manifest !== undefined) {
      const imports = isRecord(manifest) ? manifest.imports : undefined
      const entry = isRecord(imports) ? mapEntry(imports, specifier) : undefined

      return entry === undefined ? undefined : { folder, entry }
    }

    if (folder === '') return undefined
  }
}

/** The targets of a `#` import, in the order TypeScript tries them, with the folder they are relative to. */
const importsTargets = (
  ctx: Context,
  file: string,
  { specifier, usage }: Import
): { folder: string; targets: string[]; lookup?: Lookup } => {
  const found = importsEntry(ctx, file, specifier)

  if (found === undefined) return { folder: '', targets: [] }

  const config = ctx.config(join(ctx.root, file))
  const parsed = ctx.parsed(config)

  // `resolvePackageJsonImports: false` turns `#` imports off.
  if (!ctx.resolution(config).packageImports) return { folder: '', targets: [] }

  const esm = isEsm(ctx, parsed, join(ctx.root, file), usage)
  const match = found.entry.match
  const targets = exportTargets(found.entry.value, conditionsFor(ctx.resolution(config), parsed.kind, esm), ctx.version)

  return {
    folder: found.folder,
    targets: targets.map(target => (match === undefined ? target : target.replaceAll('*', match))),
    lookup: ctx.resolution(config)
  }
}

/**
 * The package a `#` import names when its package.json maps it to one, as `"#core": "@a/core"`:
 * the first target that resolves, in TypeScript's order, when that is a package rather than a
 * file of the package; when none resolves, the first package among them, which may be one not
 * built yet. Undefined when it maps to a file, or to nothing.
 */
const importsPackage = (ctx: Context, file: string, imported: Import): string | undefined => {
  const { folder, targets, lookup } = importsTargets(ctx, file, imported)
  let fallback: string | undefined

  // As TypeScript does, a target that resolves to nothing passes to the next one.
  for (const target of targets) {
    if (target.startsWith('./')) {
      if (fileAt(join(ctx.root, folder, target), lookup) !== undefined) return undefined

      continue
    }

    if (target.startsWith('#') || target.startsWith('/')) continue

    const name = packageOf(target)
    const found = ctx.byName.has(name)
      ? resolution(ctx, file, target, imported.usage).ok
      : ctx.installed(toPosix(dirname(file)), name)

    if (found) return target

    fallback ??= target
  }

  // None resolves: the first package, so an unbuilt one is still reported.
  return fallback
}

/**
 * The file a `#` subpath import leads to, from the `imports` field of the package.json nearest to
 * the importing file, with the conditions of its mode. Undefined when it leads to no file in the
 * repo, or to a package.
 */
const subpathImport = (
  ctx: Context,
  file: string,
  specifier: string,
  usage: Usage,
  canonicalRoot: string
): string | undefined => {
  const { folder, targets, lookup } = importsTargets(ctx, file, { specifier, usage })

  // The first target that leads to a source file in the repo, as TypeScript tries them in turn.
  for (const target of targets) {
    const source = target.startsWith('./') ? fileAt(join(ctx.root, folder, target), lookup) : undefined
    const found = source === undefined ? undefined : repoFile(canonicalRoot, source)

    if (found !== undefined) return found
  }

  return undefined
}

/**
 * Where a bare specifier in a scanned file leads: a file in the repo to follow, undefined when it
 * leads nowhere pawl needs to follow, or false when pawl cannot tell. With the project's
 * TypeScript, TypeScript resolves it under the file's tsconfig. Without it, pawl places it itself:
 * a dependency, a workspace package or a Node built-in is followed by name instead; then the
 * tsconfig's `paths`, then a `#` subpath import through the nearest package.json `imports`. A
 * specifier with a scheme, such as `astro:content`, or one that is no package name, such as
 * `$app/stores`, is a module a tool provides, and a package Node finds from the file is one outside
 * the repo; neither leads anywhere. Any other bare name is one pawl cannot tell.
 */
const aliasFollower = (
  ctx: Context
): ((file: string, specifier: string, usage: Usage) => string | undefined | false) => {
  const workspaceNames = new Set(ctx.byName.keys())
  const rootNames = new Set(dependencyNames(ctx.manifest('')))
  const canonicalRoot = canonicalPath(ctx.root)
  // TypeScript's answers, per tsconfig, importing folder, mode and specifier, as for workspace imports.
  const answers = new Map<string, { file: string | undefined }>()

  return (file, specifier, usage) => {
    const path = join(ctx.root, file)
    const config = ctx.config(path)
    const ts = ctx.ts

    if (ts !== null) {
      if (isBuiltin(specifier)) return

      const parsed = ctx.parsed(config)
      const esm = isEsm(ctx, parsed, path, usage)
      // Per importing folder: node_modules, `#` imports and package.json lookups all start there.
      const key = `${config}\0${toPosix(dirname(file))}\0${esm}\0${specifier}`
      const known = answers.get(key)

      if (known) return known.file

      const resolved = resolveModule(ts, parsed.options, path, specifier, esm)
      const found = resolved === undefined ? undefined : traversable(ctx, canonicalRoot, resolved)

      answers.set(key, { file: found })

      return found
    }

    const name = packageOf(specifier)

    if (isBuiltin(specifier) || workspaceNames.has(name)) return

    // As TypeScript does, paths come before node_modules, even for a name the package depends on.
    const resolution = ctx.resolution(config)

    for (const source of [
      ...pathTargets(resolution.paths, specifier).map(target =>
        fileAt(resolve(resolution.pathsBase, target), resolution)
      ),
      baseUrlFile(resolution, specifier)
    ]) {
      const found = source === undefined ? undefined : repoFile(canonicalRoot, source)

      if (found !== undefined) return found
    }

    if (specifier.startsWith('#')) return subpathImport(ctx, file, specifier, usage, canonicalRoot)

    // An installed package, or only its `@types` package: its declarations are read when they can
    // lead to a workspace package.
    if (
      !SCHEME.test(specifier) &&
      PACKAGE_NAME.test(name) &&
      [name, typesPackageName(name)].some(installed => nodeModulesFolder(dirname(path), installed) !== undefined)
    )
      return installedDeclaration(ctx, file, specifier, usage, canonicalRoot)

    if (rootNames.has(name) || dependencyNames(ctx.manifest(packageDirOf(ctx.packages, file))).includes(name)) return

    if (SCHEME.test(specifier) || !PACKAGE_NAME.test(name) || ctx.installed(toPosix(dirname(file)), name)) return

    // An installed package's own import pawl cannot place, as a peer it leaves to the app, is its own.
    return isInstalledFile(file) ? undefined : false
  }
}

/**
 * The workspace packages `files` reach, with the specifiers of each that fail, or undefined when
 * pawl cannot tell, past `limits` or at a bare specifier in `files`' imports it cannot place. A
 * file reaches a package by an import of it that resolves to nothing, when it consumes the package
 * (see `consumes`) and a build would fix that (see `buildFixes`), and through relative imports,
 * aliases and `#` imports, followed from file to file (see `traverse`). An import of a workspace
 * package that resolves reaches what the file it resolves to does: its built declaration, or the
 * source of a referenced project that stands for it, and what that file imports in turn. The
 * package's other files, which that entry does not import, are not read.
 */
const reach = (
  ctx: Context,
  files: readonly string[],
  limits: ScanLimits,
  engine: TypedEngine,
  ignored: (file: string) => boolean
): Map<string, Set<string>> | undefined => {
  const found = new Map<string, Set<string>>()
  // One import of a workspace package: reached when it fails. One that resolves leads the
  // traversal to the file it resolves to, which reads that file's own imports.
  const visit = (file: string, imported: Import, name: string, workspace: Workspace): void => {
    const { specifier } = imported

    if (buildWouldFix(ctx, file, imported, name, workspace))
      found.set(name, (found.get(name) ?? new Set()).add(specifier))
  }
  // The engine lints none of the files it ignores, but reads the types of those its files import.
  const roots = files.filter(file => TYPED_FILES[engine].test(file) && !ignored(file))

  return traverse(ctx, roots, limits, { reads: 0, bytes: 0 }, true, visit) === 'done' ? found : undefined
}

/**
 * The packages of `unbuilt` that `files` reach (see `reach`). Past `IMPORT_SCAN_FILES` files or
 * `IMPORT_SCAN_BYTES` read, or at a bare specifier pawl cannot place, every unbuilt package counts
 * as reached, so the check stays blocked. `packages` are the workspace package folders.
 */
export const importedBy = (
  root: string,
  files: readonly string[],
  unbuilt: readonly UnbuiltPackage[],
  packages: readonly string[] = [],
  limits: ScanLimits = DEFAULT_LIMITS,
  // Not public: a test passes null to use pawl's own reading of the rules instead of TypeScript.
  typescript: TypeScriptResolver | null = projectTypeScript(root, packages) ?? null,
  options: ScanOptions = {}
): UnbuiltPackage[] => {
  const { engine = 'ESLint', ignored = NONE, untyped = NONE } = options

  if (unbuilt.length === 0) return []

  // The folders of the unbuilt packages too, for a caller that names none.
  const dirs = [...new Set([...packages, ...unbuilt.map(entry => entry.dir)])]
  const reached = reach(
    context(root, dirs, typescript, options.listing),
    files,
    limits,
    engine,
    file => ignored(file) || untyped(file)
  )

  return reached === undefined ? [...unbuilt] : unbuilt.filter(entry => reached.has(entry.name))
}

/** What one check found for one engine: the whole workspace, and the part its files reach. */
interface EngineAnswers {
  full?: UnbuiltPackage[]
  scoped?: UnbuiltPackage[]
}

/** One check's view of a workspace: what it read, the files it checks, and the answers so far. */
interface Session {
  root: string
  /**
   * What the session reads, made on the first question an engine asks: loading the project's
   * TypeScript runs its code, which only a type-aware engine that inspects the project needs. The
   * first question's listing of the files holds for the check, as every engine shares its policy.
   */
  ctx: (listing: ListOptions) => Context
  scope?: readonly string[]
  answers: Partial<Record<TypedEngine, EngineAnswers>>
}

/** One session per workspace a check detected, so every engine and step shares its reading. */
const sessions = new WeakMap<object, Session>()

const sessionFor = (root: string, workspace: { readonly packages: readonly string[] }): Session => {
  const known = sessions.get(workspace)

  if (known && known.root === root) return known

  let ctx: Context | undefined
  const session: Session = {
    root,
    ctx: listing => {
      ctx ??= context(root, workspace.packages, projectTypeScript(root, workspace.packages) ?? null, listing)

      return ctx
    },
    answers: {}
  }

  sessions.set(workspace, session)

  return session
}

/**
 * Narrow what `workspaceUnbuilt` reports for a detected workspace to the packages the files a
 * check looks at reach, such as the files of `--changed` or of the Git hook. The type-aware rules
 * read no other package's types, so the others need no build there. Call it before the engines
 * inspect the project. It only records the files: nothing is read, and the project's TypeScript
 * is not loaded, until a type-aware engine asks `workspaceUnbuilt`.
 */
export const narrowWorkspaceTypes = (
  root: string,
  workspace: { readonly packages: readonly string[] },
  files: readonly string[]
): void => {
  const session = sessionFor(root, workspace)

  if (session.scope === files) return

  session.scope = files

  for (const answers of Object.values(session.answers)) delete answers.scoped
}

/**
 * The unbuilt packages of a detected workspace for an engine's type-aware rules, read once per
 * check and shared by every step that asks (see `unbuiltWorkspacePackages`). After
 * `narrowWorkspaceTypes`, only those its files reach; when pawl cannot tell what they reach, all
 * of them.
 */
export const workspaceUnbuilt = (
  root: string,
  workspace: { readonly packages: readonly string[] },
  engine: TypedEngine,
  // The files the engines ignore, as `ignoreMatcher` gives them for the check's policy, and the
  // files the engine lints without types.
  options: Omit<ScanOptions, 'engine'> = {}
): UnbuiltPackage[] => {
  const { ignored = NONE, untyped = NONE } = options
  const skipped = (file: string): boolean => ignored(file) || untyped(file)
  const session = sessionFor(root, workspace)
  const ctx = (): Context => session.ctx(options.listing ?? {})
  const answers = session.answers[engine] ?? {}

  session.answers[engine] = answers

  const whole = (): UnbuiltPackage[] => {
    answers.full ??= fullScan(ctx(), WORKSPACE_LIMITS, engine, skipped)

    return answers.full
  }

  if (session.scope === undefined) return whole()

  if (answers.scoped === undefined) {
    const reached = reach(ctx(), session.scope, DEFAULT_LIMITS, engine, skipped)

    answers.scoped =
      reached === undefined
        ? whole()
        : [...reached.keys()].sort().flatMap(name => unbuiltEntry(ctx(), name, reached.get(name) ?? []))
  }

  return answers.scoped
}
