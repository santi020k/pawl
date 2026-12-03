/**
 * Pawl's own reading of the tsconfig files of a project: the options that decide where TypeScript
 * finds a package, which tsconfig owns a file, and the projects a tsconfig references. For when the
 * project's TypeScript has no API pawl can call, as TypeScript 7 has none.
 */
import { existsSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { toPosix } from '../utils/fs.ts'
import { isRecord, readJsonc } from '../utils/json.ts'

/** How TypeScript resolves a package: by its `exports` as a bundler does, as Node does, or the old way without them. */
export type ResolutionKind = 'bundler' | 'node16' | 'node10'

/** The compiler options of a tsconfig that decide where TypeScript reads a package from. */
export interface Resolution {
  /** The tsconfig's `customConditions`. */
  custom: string[]
  /** How TypeScript resolves packages under it. */
  kind: ResolutionKind
  /** `module: commonjs`, under which TypeScript reads even the imports of bundler resolution as CommonJS. */
  commonjs: boolean
  /** The `paths` entries, with the folder their targets are relative to. */
  paths: Record<string, unknown>
  pathsBase: string
  /** The `rootDirs`, as absolute folders, in their order. */
  rootDirs: string[]
  /**
   * False when `disableSourceOfProjectReferenceRedirect` is set: then the TypeScript language
   * service reads the declarations of referenced projects, not their source.
   */
  sourceRedirect: boolean
  /** The `moduleSuffixes` TypeScript tries before each extension, `['']` by default. */
  moduleSuffixes: string[]
  /** The project's TypeScript version, which picks a package's `typesVersions` range. */
  version: string
  /** Whether TypeScript reads `exports` (`resolvePackageJsonExports`), and `imports` (`resolvePackageJsonImports`). */
  packageExports: boolean
  packageImports: boolean
  /** The `baseUrl`, absolute, from which TypeScript also resolves bare names, when one is set. */
  baseUrl: string | undefined
  /**
   * The packages `types` loads into every file of the project, as a reference directive would; `*`
   * stands for every package in the type roots. Undefined when the tsconfig does not set it.
   */
  types: string[] | undefined
  /** The `typeRoots`, absolute, when set; else TypeScript looks in each `node_modules/@types` up the tree. */
  typeRoots: string[] | undefined
  /** The `jsx` option, lower-cased, as `react-jsx`, when set. */
  jsx: string | undefined
  /** The `jsxImportSource`, the package whose JSX runtime TypeScript imports into JSX files, when set. */
  jsxImportSource: string | undefined
}

/** One tsconfig file as written: its compiler options, what it extends and the files it lists. */
interface ConfigFile {
  options: Record<string, unknown>
  extends: string[]
  files: unknown
  include: unknown
  exclude: unknown
  references: string[]
}

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : []

const readConfig = (file: string): ConfigFile => {
  const { value } = readJsonc<unknown>(file)
  const config = isRecord(value) ? value : {}
  const parents = config.extends
  const references = Array.isArray(config.references)
    ? config.references.flatMap(entry => (isRecord(entry) && typeof entry.path === 'string' ? [entry.path] : []))
    : []

  return {
    options: isRecord(config.compilerOptions) ? config.compilerOptions : {},
    extends: Array.isArray(parents) ? strings(parents) : strings([parents]),
    files: config.files,
    include: config.include,
    exclude: config.exclude,
    references
  }
}

/** How deep pawl follows a chain of tsconfig `extends`, and of project `references`. */
const MAX_CONFIG_DEPTH = 16

/** Tsconfig files read once each. */
export type ConfigCache = Map<string, ConfigFile>

const isJsonFile = (path: string): boolean => path.endsWith('.json') && existsSync(path)

/** The conditions TypeScript matches in `exports` when it looks up a tsconfig a package exports. */
const CONFIG_CONDITIONS = new Set(['require', 'node', 'types', 'default'])

/** The targets an `exports` entry leads to under `CONFIG_CONDITIONS`, in the order TypeScript tries them. */
const configTargets = (value: unknown, depth = 0): string[] => {
  if (depth > MAX_CONFIG_DEPTH) return []
  if (typeof value === 'string') return [value]
  if (Array.isArray(value)) return value.flatMap(entry => configTargets(entry, depth + 1))

  return isRecord(value)
    ? Object.entries(value).flatMap(([key, entry]) =>
        CONFIG_CONDITIONS.has(key) ? configTargets(entry, depth + 1) : []
      )
    : []
}

/**
 * The `exports` entry of a package for a subpath, `"."` or `"./base.json"`: the exact key, else
 * the pattern with one `*` whose prefix, then whole key, is longest, as Node and TypeScript pick
 * it, with what the `*` matched put in each target. Undefined when the package exports none.
 */
const exportedConfig = (exports: unknown, subpath: string): string[] | undefined => {
  if (!isRecord(exports) || !Object.keys(exports).some(key => key.startsWith('.')))
    return subpath === '.' && exports !== undefined && exports !== null ? configTargets(exports) : undefined

  if (Object.hasOwn(exports, subpath)) return configTargets(exports[subpath])

  let best: { prefix: string; key: string; match: string } | undefined

  for (const key of Object.keys(exports)) {
    const star = key.indexOf('*')

    if (star === -1 || key.indexOf('*', star + 1) !== -1) continue

    const prefix = key.slice(0, star)
    const suffix = key.slice(star + 1)
    const better =
      best === undefined ||
      prefix.length > best.prefix.length ||
      (prefix.length === best.prefix.length && key.length > best.key.length)

    if (subpath.length >= key.length - 1 && subpath.startsWith(prefix) && subpath.endsWith(suffix) && better)
      best = { prefix, key, match: subpath.slice(prefix.length, subpath.length - suffix.length) }
  }

  const found = best

  return found && configTargets(exports[found.key]).map(target => target.replaceAll('*', found.match))
}

/** The folder of a package Node finds from `dir`: in a node_modules folder from there up. */
const packageFolder = (dir: string, name: string): string | undefined => {
  for (let current = dir; ; current = dirname(current)) {
    const folder = join(current, 'node_modules', name)

    if (existsSync(join(folder, 'package.json'))) return folder
    if (dirname(current) === current) return undefined
  }
}

/**
 * The file an `extends` entry names, as TypeScript 6 finds it: a path relative to the tsconfig,
 * with `.json` added when it has none, or a package by Node's resolution for JSON. A package with
 * `exports` is read through them for the subpath, `"."` for the package itself. Without them, the
 * package itself is the file its package.json `tsconfig` field names, else its `tsconfig.json`,
 * and a subpath is that file, with `.json` added when it has none, or that folder's
 * `tsconfig.json`. Undefined when there is none.
 */
const extendedFile = (dir: string, spec: string): string | undefined => {
  if (spec.startsWith('./') || spec.startsWith('../') || isAbsolute(spec)) {
    const path = resolve(dir, spec)

    return [path, `${path}.json`].find(isJsonFile)
  }

  const parts = spec.split('/')
  const length = spec.startsWith('@') ? 2 : 1
  const name = parts.slice(0, length).join('/')
  const rest = parts.slice(length).join('/')
  const folder = packageFolder(dir, name)

  if (folder === undefined) return undefined

  const { value: manifest } = readJsonc<unknown>(join(folder, 'package.json'))
  const record = isRecord(manifest) ? manifest : {}
  const exported = exportedConfig(record.exports, rest === '' ? '.' : `./${rest}`)

  if (exported !== undefined)
    return exported
      .filter(target => target.startsWith('./'))
      .flatMap(target => [resolve(folder, target), `${resolve(folder, target)}.json`])
      .find(isJsonFile)

  if (rest === '') {
    const field = typeof record.tsconfig === 'string' ? [resolve(folder, record.tsconfig)] : []

    return [...field, join(folder, 'tsconfig.json')].find(isJsonFile)
  }

  const path = resolve(folder, rest)

  return [path, `${path}.json`, join(path, 'tsconfig.json')].find(isJsonFile)
}

const read = (file: string, cache: ConfigCache): ConfigFile => {
  const known = cache.get(file)

  if (known) return known

  const config = readConfig(file)

  cache.set(file, config)

  return config
}

/**
 * A tsconfig and every file it extends, in the order TypeScript applies them: each `extends` entry
 * in turn with its own chain first, later entries over earlier ones, and the file itself last.
 * A chain stops at `MAX_CONFIG_DEPTH` and at a file it already passed through.
 */
const configLayers = (
  file: string,
  cache: ConfigCache,
  trail: ReadonlySet<string> = new Set(),
  depth = 0
): { dir: string; config: ConfigFile }[] => {
  if (depth > MAX_CONFIG_DEPTH || trail.has(file)) return []

  const config = read(file, cache)
  const dir = dirname(file)
  const next = new Set([...trail, file])
  const parents = config.extends.flatMap(spec => {
    const parent = extendedFile(dir, spec)

    return parent === undefined ? [] : configLayers(parent, cache, next, depth + 1)
  })

  return [...parents, { dir, config }]
}

const lower = (value: unknown): string | undefined => (typeof value === 'string' ? value.toLowerCase() : undefined)

/**
 * The resolution TypeScript uses for a tsconfig's `moduleResolution` and `module`, as the
 * TypeScript of `major` sets them by default. TypeScript 6 and later resolve as a bundler does
 * unless `module` is a Node one; TypeScript 5 resolves the old way, without `exports`, unless
 * `module` is a Node one or `preserve`.
 */
export const resolutionKind = (moduleResolution: unknown, module: unknown, major: number): ResolutionKind => {
  const set = lower(moduleResolution)

  if (set === 'bundler') return 'bundler'
  if (set === 'node16' || set === 'nodenext') return 'node16'
  if (set !== undefined) return 'node10'

  const kind = lower(module)

  if (kind === 'node16' || kind === 'node18' || kind === 'node20' || kind === 'nodenext') return 'node16'
  if (kind === 'preserve') return 'bundler'

  return major >= 6 ? 'bundler' : 'node10'
}

/**
 * A tsconfig's `customConditions`, `paths` and `baseUrl`, and its resolution, with those of every
 * file it extends, by path or by package. `paths` targets are relative to the effective `baseUrl`,
 * or else to the file that sets `paths`. `version` is the project's TypeScript version.
 */
export const configResolution = (file: string, cache: ConfigCache, version: string): Resolution => {
  const major = Number.parseInt(version, 10) || 7
  let conditions: unknown = []
  let moduleResolution: unknown
  let module: unknown
  let paths: Record<string, unknown> = {}
  let pathsDir = dirname(file)
  let baseUrl: string | undefined
  let rootDirs: string[] = []
  let disableRedirect = false
  let moduleSuffixes: string[] = ['']
  let packageExports: boolean | undefined
  let packageImports: boolean | undefined
  let types: string[] | undefined
  let typeRoots: string[] | undefined
  let jsx: string | undefined
  let jsxImportSource: string | undefined

  // As TypeScript does: the last layer to set each option wins, a baseUrl resolves from the folder
  // of the file that sets it, and paths resolve against that baseUrl when there is one, else
  // against the folder of the file that sets paths.
  for (const { dir, config } of existsSync(file) ? configLayers(file, cache) : []) {
    const { options } = config

    if (Array.isArray(options.customConditions)) conditions = options.customConditions
    if (options.moduleResolution !== undefined) moduleResolution = options.moduleResolution
    if (options.module !== undefined) module = options.module
    if (isRecord(options.paths)) {
      paths = options.paths
      pathsDir = dir
    }
    if (typeof options.baseUrl === 'string') baseUrl = resolve(dir, options.baseUrl)
    if (Array.isArray(options.rootDirs)) rootDirs = strings(options.rootDirs).map(entry => resolve(dir, entry))
    if (typeof options.disableSourceOfProjectReferenceRedirect === 'boolean')
      disableRedirect = options.disableSourceOfProjectReferenceRedirect
    if (Array.isArray(options.moduleSuffixes)) moduleSuffixes = strings(options.moduleSuffixes)
    if (typeof options.resolvePackageJsonExports === 'boolean') packageExports = options.resolvePackageJsonExports
    if (typeof options.resolvePackageJsonImports === 'boolean') packageImports = options.resolvePackageJsonImports
    if (Array.isArray(options.types)) types = strings(options.types)
    if (Array.isArray(options.typeRoots)) typeRoots = strings(options.typeRoots).map(entry => resolve(dir, entry))
    if (typeof options.jsx === 'string') jsx = options.jsx.toLowerCase()
    if (typeof options.jsxImportSource === 'string') jsxImportSource = options.jsxImportSource
  }

  const kind = resolutionKind(moduleResolution, module, major)

  return {
    custom: strings(conditions),
    kind,
    commonjs: lower(module) === 'commonjs',
    paths,
    pathsBase: baseUrl ?? pathsDir,
    rootDirs,
    sourceRedirect: !disableRedirect,
    moduleSuffixes: moduleSuffixes.length > 0 ? moduleSuffixes : [''],
    version,
    // The old resolution reads neither and Node resolution always both. As in TypeScript 6, only
    // bundler resolution lets `resolvePackageJsonExports` and `resolvePackageJsonImports` turn them off.
    packageExports: kind === 'node16' || (kind === 'bundler' && packageExports !== false),
    packageImports: kind === 'node16' || (kind === 'bundler' && packageImports !== false),
    baseUrl,
    types,
    typeRoots,
    jsx,
    jsxImportSource
  }
}

/**
 * True when one path segment matches one segment of a tsconfig `include` pattern, with `*` for any
 * run of characters and `?` for one. The usual two-pointer match: it backs up only to the last `*`.
 */
const segmentMatches = (pattern: string, name: string): boolean => {
  let p = 0
  let n = 0
  let star = -1
  let mark = 0

  while (n < name.length) {
    if (p < pattern.length && (pattern[p] === '?' || pattern[p] === name[n])) {
      p++
      n++
    } else if (p < pattern.length && pattern[p] === '*') {
      star = p++
      mark = n
    } else if (star === -1) {
      return false
    } else {
      p = star + 1
      n = ++mark
    }
  }

  while (p < pattern.length && pattern[p] === '*') p++

  return p === pattern.length
}

/** True when a path, split into segments, matches a pattern split the same way, where `**` is any number of folders. */
const pathMatches = (pattern: readonly string[], path: readonly string[]): boolean => {
  // reach[j]: the pattern so far matches the first j segments of the path.
  let reach: boolean[] = new Array<boolean>(path.length + 1).fill(false)

  reach[0] = true

  for (const part of pattern) {
    const next: boolean[] = new Array<boolean>(path.length + 1).fill(false)

    for (let index = 0; index <= path.length; index++) {
      if (!reach[index]) continue
      if (part === '**') {
        for (let rest = index; rest <= path.length; rest++) next[rest] = true

        break
      }
      if (index < path.length && segmentMatches(part, path[index] ?? '')) next[index + 1] = true
    }

    reach = next
  }

  return reach[path.length] === true
}

/**
 * True when a file is matched by one `include` or `exclude` pattern of a tsconfig in `dir`. A
 * pattern whose last part has neither a wildcard nor an extension names a folder, and everything
 * in it, as TypeScript reads it.
 */
const patternMatches = (dir: string, pattern: string, file: string): boolean => {
  const path = toPosix(relative(dir, file))
  const parts = toPosix(relative(dir, resolve(dir, pattern)))
    .split('/')
    .filter(part => part !== '' && part !== '.')
  const last = parts.at(-1) ?? ''
  const folder = !/[*?]/.test(last) && !last.includes('.')
  const full = folder ? [...parts, '**', '*'] : parts

  if (path.startsWith('../') && !full.some(part => part === '..')) return false

  return pathMatches(full, path.split('/'))
}

/** True when a file is in a folder, at any depth. */
const within = (folder: string, file: string): boolean => {
  const below = toPosix(relative(folder, file))

  return below !== '' && below !== '..' && !below.startsWith('../') && !isAbsolute(below)
}

/**
 * True when a tsconfig includes a file: its `files`, else its `include` patterns, or every file
 * below it when it names neither, less its `exclude` patterns. Each of the three comes from the
 * last file in the `extends` chain that sets it, relative to that file. Without `exclude` anywhere
 * in the chain, TypeScript excludes the effective `outDir` and `declarationDir` instead, from the
 * patterns only: a file `files` lists is included wherever it is.
 */
const includedByRules = (file: string, config: string, cache: ConfigCache): boolean => {
  let files: { dir: string; value: unknown } | undefined
  let include: { dir: string; value: unknown } | undefined
  let exclude: { dir: string; value: unknown } | undefined
  let outputs: { outDir?: string; declarationDir?: string } = {}

  for (const layer of configLayers(config, cache)) {
    const { options } = layer.config

    if (layer.config.files !== undefined) files = { dir: layer.dir, value: layer.config.files }
    if (layer.config.include !== undefined) include = { dir: layer.dir, value: layer.config.include }
    if (layer.config.exclude !== undefined) exclude = { dir: layer.dir, value: layer.config.exclude }
    if (typeof options.outDir === 'string') outputs = { ...outputs, outDir: resolve(layer.dir, options.outDir) }
    if (typeof options.declarationDir === 'string')
      outputs = { ...outputs, declarationDir: resolve(layer.dir, options.declarationDir) }
  }

  if (files && strings(files.value).some(entry => resolve(files.dir, entry) === file)) return true

  // Without include, a tsconfig that lists files includes only them, and one that lists neither everything.
  let patterns = files ? [] : ['**/*']

  if (include) patterns = strings(include.value)

  const base = include?.dir ?? dirname(config)

  if (!patterns.some(pattern => patternMatches(base, pattern, file))) return false

  if (exclude === undefined)
    return ![outputs.outDir, outputs.declarationDir].some(folder => folder !== undefined && within(folder, file))

  return !strings(exclude.value).some(pattern => patternMatches(exclude.dir, pattern, file))
}

/**
 * The config of a folder's project, as tsserver, and so typescript-eslint's project service, looks
 * for one: its tsconfig.json, else its jsconfig.json, which TypeScript reads with its own defaults,
 * `allowJs` among them, from the file's name. Undefined when it has neither.
 */
export const projectConfigIn = (dir: string): string | undefined =>
  [join(dir, 'tsconfig.json'), join(dir, 'jsconfig.json')].find(existsSync)

/**
 * The config of the project at the root: its tsconfig.json or jsconfig.json (see
 * `projectConfigIn`), else the tsconfig.json it would have.
 */
export const rootProjectConfig = (root: string): string => projectConfigIn(root) ?? join(root, 'tsconfig.json')

/** The tsconfig file a project reference names: the file, or the tsconfig.json of the folder. */
const referencedConfig = (dir: string, path: string): string | undefined => {
  const target = resolve(dir, path)

  return [target, join(target, 'tsconfig.json')].find(isJsonFile)
}

/**
 * The tsconfig that owns a file, as the TypeScript language service finds it: the nearest
 * tsconfig.json or jsconfig.json (see `projectConfigIn`) from the file's folder up to the root, or
 * the root's tsconfig.json. When that one is a solution
 * config that does not include the file itself, such as `{ "files": [], "references": [...] }`,
 * the first project it references, at any depth, that does. `file` is absolute. `owns` answers
 * whether a tsconfig includes a file when the project's TypeScript can tell, from the file list it
 * parses; undefined leaves it to pawl's own reading (see `includedByRules`).
 */
export const ownerConfig = (
  root: string,
  file: string,
  cache: ConfigCache,
  owns: (config: string, file: string) => boolean | undefined = () => undefined
): string => {
  const includes = (config: string): boolean => owns(config, file) ?? includedByRules(file, config, cache)

  let nearest = join(root, 'tsconfig.json')

  for (let dir = dirname(file); ; dir = dirname(dir)) {
    const below = toPosix(relative(root, dir))

    if (below.startsWith('../') || below === '..' || isAbsolute(below)) break

    const candidate = projectConfigIn(dir)

    if (candidate !== undefined) {
      nearest = candidate
      break
    }

    if (below === '') break
  }

  if (!existsSync(nearest) || includes(nearest)) return nearest

  const seen = new Set([nearest])
  const queue = read(nearest, cache).references.flatMap(path => referencedConfig(dirname(nearest), path) ?? [])

  for (let index = 0; index < queue.length && index < MAX_CONFIG_DEPTH * 4; index++) {
    const config = queue[index] ?? ''

    if (seen.has(config)) continue

    seen.add(config)

    if (includes(config)) return config

    queue.push(...read(config, cache).references.flatMap(path => referencedConfig(dirname(config), path) ?? []))
  }

  return nearest
}

/** A project a tsconfig references: where its sources are, and where its build writes declarations. */
export interface ReferencedProject {
  /** The folder of its tsconfig. */
  dir: string
  /** Its `rootDir`, when set. */
  rootDir: string | undefined
  /** Its `declarationDir`, else its `outDir`, when either is set. */
  outDir: string | undefined
}

/**
 * Every project a tsconfig references, directly or through the projects it references. The
 * language service, and oxlint-tsgolint, read the sources of these projects in place of the
 * declarations their build would write, so an import of one needs no build.
 */
export const referencedProjects = (config: string, cache: ConfigCache): ReferencedProject[] => {
  if (!existsSync(config)) return []

  const projects: ReferencedProject[] = []
  const seen = new Set([config])
  const queue = read(config, cache).references.flatMap(path => referencedConfig(dirname(config), path) ?? [])

  for (let index = 0; index < queue.length && index < MAX_CONFIG_DEPTH * 4; index++) {
    const file = queue[index] ?? ''

    if (seen.has(file)) continue

    seen.add(file)

    let rootDir: string | undefined
    let outDir: string | undefined
    let declarationDir: string | undefined

    for (const { dir, config: layer } of configLayers(file, cache)) {
      if (typeof layer.options.rootDir === 'string') rootDir = resolve(dir, layer.options.rootDir)
      if (typeof layer.options.outDir === 'string') outDir = resolve(dir, layer.options.outDir)
      if (typeof layer.options.declarationDir === 'string') declarationDir = resolve(dir, layer.options.declarationDir)
    }

    projects.push({ dir: dirname(file), rootDir, outDir: declarationDir ?? outDir })
    queue.push(...read(file, cache).references.flatMap(path => referencedConfig(dirname(file), path) ?? []))
  }

  return projects
}
