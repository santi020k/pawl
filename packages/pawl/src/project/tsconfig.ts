/**
 * Pawl's own reading of the tsconfig files of a project: the options that decide where TypeScript
 * finds a package, which tsconfig owns a file, and the projects a tsconfig references. For when the
 * project's TypeScript has no API pawl can call, as TypeScript 7 has none.
 */
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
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
 * or else to the file that sets `paths`. `major` is the project's TypeScript major version.
 */
export const configResolution = (file: string, cache: ConfigCache, major: number): Resolution => {
  let conditions: unknown = []
  let moduleResolution: unknown
  let module: unknown
  let paths: Record<string, unknown> = {}
  let pathsDir = dirname(file)
  let baseUrl: string | undefined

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
  }

  return {
    custom: strings(conditions),
    kind: resolutionKind(moduleResolution, module, major),
    commonjs: lower(module) === 'commonjs',
    paths,
    pathsBase: baseUrl ?? pathsDir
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

/**
 * True when a tsconfig includes a file: its `files`, else its `include` patterns, or every file
 * below it when it names neither, less its `exclude` patterns. Each of the three comes from the
 * last file in the `extends` chain that sets it, relative to that file.
 */
const includes = (file: string, config: string, cache: ConfigCache): boolean => {
  let files: { dir: string; value: unknown } | undefined
  let include: { dir: string; value: unknown } | undefined
  let exclude: { dir: string; value: unknown } | undefined

  for (const layer of configLayers(config, cache)) {
    if (layer.config.files !== undefined) files = { dir: layer.dir, value: layer.config.files }
    if (layer.config.include !== undefined) include = { dir: layer.dir, value: layer.config.include }
    if (layer.config.exclude !== undefined) exclude = { dir: layer.dir, value: layer.config.exclude }
  }

  if (files && strings(files.value).some(entry => resolve(files.dir, entry) === file)) return true

  // Without include, a tsconfig that lists files includes only them, and one that lists neither everything.
  let patterns = files ? [] : ['**/*']

  if (include) patterns = strings(include.value)

  const base = include?.dir ?? dirname(config)

  if (!patterns.some(pattern => patternMatches(base, pattern, file))) return false

  return !(exclude && strings(exclude.value).some(pattern => patternMatches(exclude.dir, pattern, file)))
}

/** The tsconfig file a project reference names: the file, or the tsconfig.json of the folder. */
const referencedConfig = (dir: string, path: string): string | undefined => {
  const target = resolve(dir, path)

  return [target, join(target, 'tsconfig.json')].find(isJsonFile)
}

/**
 * The tsconfig that owns a file, as the TypeScript language service finds it: the nearest
 * tsconfig.json from the file's folder up to the root, or the root's. When that one is a solution
 * config that does not include the file itself, such as `{ "files": [], "references": [...] }`,
 * the first project it references, at any depth, that does. `file` is absolute.
 */
export const ownerConfig = (root: string, file: string, cache: ConfigCache): string => {
  let nearest = join(root, 'tsconfig.json')

  for (let dir = dirname(file); ; dir = dirname(dir)) {
    const below = toPosix(relative(root, dir))

    if (below.startsWith('../') || below === '..' || isAbsolute(below)) break

    const candidate = join(dir, 'tsconfig.json')

    if (existsSync(candidate)) {
      nearest = candidate
      break
    }

    if (below === '') break
  }

  if (!existsSync(nearest) || includes(file, nearest, cache)) return nearest

  const seen = new Set([nearest])
  const queue = read(nearest, cache).references.flatMap(path => referencedConfig(dirname(nearest), path) ?? [])

  for (let index = 0; index < queue.length && index < MAX_CONFIG_DEPTH * 4; index++) {
    const config = queue[index] ?? ''

    if (seen.has(config)) continue

    seen.add(config)

    if (includes(file, config, cache)) return config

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
