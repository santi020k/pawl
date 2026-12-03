/**
 * The root config files no tsconfig includes, such as `vitest.config.ts` or `playwright.config.ts`.
 * typescript-eslint's project service cannot parse a file outside every TypeScript project, so pawl
 * hands these to its default project (`allowDefaultProject`), within the limits it sets.
 */
import { type Dirent, existsSync, readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { ESLINT_CONFIG_FILES, OXLINT_CONFIG_FILES, PAWL_CONFIG_FILES } from '../../project/config-files.ts'
import { canonicalPath, enumValue, fileImports, importIsEsm, typeDirectiveNames } from '../../project/unbuilt.ts'
import { codeOf } from '../../utils/code.ts'
import { ancestors, toPosix } from '../../utils/fs.ts'
import { isRecord } from '../../utils/json.ts'
import { importVia } from './load.ts'

/**
 * How many files typescript-eslint lets its default project match before it stops the run
 * (`maximumDefaultProjectFileMatchCount_THIS_WILL_SLOW_DOWN_LINTING`). Pawl stays within it.
 */
export const DEFAULT_PROJECT_LIMIT = 8

/** A TypeScript config file at the root: `vite.config.ts`, `vitest.config.mts`, `playwright.config.cts`. */
const ROOT_CONFIG = /^[\w-][\w.-]*\.config\.[cm]?ts$/

/** The config files pawl already lints without a TypeScript program, wherever they are. */
const UNTYPED_ALREADY: ReadonlySet<string> = new Set([
  ...PAWL_CONFIG_FILES,
  ...ESLINT_CONFIG_FILES,
  ...OXLINT_CONFIG_FILES
])

/** How deep pawl follows a tsconfig's project references. */
const MAX_REFERENCE_DEPTH = 8

/** The part of TypeScript's API pawl uses, with what it returns read as unknown. */
interface TypeScriptApi {
  sys: unknown
  resolveModuleName?: unknown
  resolveTypeReferenceDirective?: unknown
  getEmitModuleResolutionKind?: unknown
  ModuleKind?: unknown
  ModuleResolutionKind?: unknown
  version?: unknown
  readConfigFile: (path: string, read: (path: string) => string | undefined) => unknown
  parseJsonConfigFileContent: (
    json: unknown,
    host: unknown,
    basePath: string,
    existing?: undefined,
    configFileName?: string
  ) => unknown
}

const isTypeScriptApi = (value: unknown): value is TypeScriptApi =>
  isRecord(value) &&
  isRecord(value.sys) &&
  typeof value.readConfigFile === 'function' &&
  typeof value.parseJsonConfigFileContent === 'function'

const readText = (path: string): string | undefined => {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return undefined
  }
}

const isFile = (entry: Dirent): boolean => entry.isFile() || entry.isSymbolicLink()

/** The TypeScript config files at the root that pawl does not already lint untyped, sorted. */
export const rootConfigFiles = (root: string): string[] => {
  let entries: Dirent[]

  try {
    entries = readdirSync(root, { withFileTypes: true })
  } catch {
    return []
  }

  return entries
    .filter(entry => isFile(entry) && ROOT_CONFIG.test(entry.name) && !UNTYPED_ALREADY.has(entry.name))
    .map(entry => entry.name)
    .sort()
}

/** A JavaScript file: TypeScript takes one in only with `allowJs`, and from a package only as deep as `maxNodeModuleJsDepth`. */
const JS_FILE = /\.[cm]?jsx?$/

/** `allowJs` as TypeScript reads it: when it is not set, `checkJs` turns it on. */
const allowsJs = (options: unknown): boolean =>
  isRecord(options) && (options.allowJs === undefined ? options.checkJs === true : options.allowJs === true)

/** A resolved import: the file, and whether TypeScript found it as an installed package (`isExternalLibraryImport`). */
interface Resolved {
  path: string
  external: boolean
}

/** The file a resolution names, with TypeScript's flag for an installed package. */
const resolvedFile = (resolution: unknown): Resolved[] =>
  isRecord(resolution) && typeof resolution.resolvedFileName === 'string'
    ? [{ path: resolution.resolvedFileName, external: resolution.isExternalLibraryImport === true }]
    : []

/** A TypeScript file, where TypeScript follows `import x = require()` but not a plain `require()` call. */
const TS_FILE = /\.[cm]?tsx?$/

/** An `import x = require('...')` declaration in a file's code, with its specifier. */
const IMPORT_EQUALS = /\bimport\s+(?:type\s+)?[\w$]+\s*=\s*require\s*\(\s*(["'])([^"'\n]+)\1/g

/**
 * The imports of a file that TypeScript adds to a program, as `fileImports` finds them. In a
 * TypeScript file a plain `require()` call is only a function call to TypeScript, so only as many
 * `require` imports of a specifier count as the file's `import x = require()` declarations name it.
 * In a JavaScript file every `require()` call counts.
 */
const programImports = (text: string, file: string): ReturnType<typeof fileImports> => {
  const found = fileImports(text, file)

  if (!TS_FILE.test(file) || !found.modules.some(({ usage }) => usage === 'require')) return found

  const declared = new Map<string, number>()

  for (const match of codeOf(text, { specifiersOnly: true, jsx: file.endsWith('x') }).matchAll(IMPORT_EQUALS)) {
    const specifier = match[2] ?? ''

    declared.set(specifier, (declared.get(specifier) ?? 0) + 1)
  }

  return {
    ...found,
    modules: found.modules.filter(({ specifier, usage }) => {
      if (usage !== 'require') return true

      const left = declared.get(specifier) ?? 0

      declared.set(specifier, left - 1)

      return left > 0
    })
  }
}

/** How many files pawl reads following imports from a tsconfig's root files. */
const PROGRAM_FILE_LIMIT = 20_000

/** The files a walk reached, and whether it read every file it found or stopped at its limit. */
interface Walk {
  files: Set<string>
  complete: boolean
}

/**
 * The files of the repo a TypeScript program takes in through imports from its root files: each
 * module specifier and `/// <reference path>` the unbuilt check's scan finds (see `fileImports`),
 * resolved with the tsconfig's options in the mode TypeScript uses for that import (see
 * `importIsEsm`), and followed. Installed declarations are followed too, as a package's `.d.ts`
 * can re-export a file of the repo, but only the repo's own files outside node_modules are given
 * back. Up to `PROGRAM_FILE_LIMIT` files read, as absolute paths with forward slashes. Empty without
 * the API. Incomplete when the limit stopped it with files left to read, whose imports it never saw.
 */
const importedFiles = (ts: TypeScriptApi, roots: readonly string[], options: unknown, root: string): Walk => {
  const found = new Set<string>()
  const resolveName = ts.resolveModuleName
  const resolveReference = ts.resolveTypeReferenceDirective

  if (typeof resolveName !== 'function') return { files: found, complete: true }

  const esmMode = enumValue(ts.ModuleKind, 'ESNext', 99)
  const commonjsMode = enumValue(ts.ModuleKind, 'CommonJS', 1)
  // Every path in one canonical form, as the unbuilt check compares them: 8.3 names, separators and drive letters.
  const canonicalRoot = canonicalPath(root)
  const inRepo = (file: string): boolean => {
    const below = toPosix(relative(canonicalRoot, file))

    return !below.startsWith('../') && !isAbsolute(below) && !below.split('/').includes('node_modules')
  }
  // As TypeScript adds an imported file: JavaScript only with `allowJs`, and JavaScript of an installed
  // package only as deep as `maxNodeModuleJsDepth` (0 by default). Each installed resolution is a level.
  const allowJs = allowsJs(options)
  const jsDepth =
    isRecord(options) && typeof options.maxNodeModuleJsDepth === 'number' ? options.maxNodeModuleJsDepth : 0
  const followed = (file: string, external: boolean, depth: number): boolean =>
    !JS_FILE.test(file) || (allowJs && (!external || depth <= jsDepth))
  const queue = [...roots]
  // How deep in node_modules each file was reached, at the least: TypeScript keeps a file found
  // deeper than its JavaScript limit once it finds it again within the limit.
  const depths = new Map(queue.map(file => [canonicalPath(file), 0]))
  let complete = true

  for (const file of queue) {
    if (depths.size > PROGRAM_FILE_LIMIT) {
      complete = false
      break
    }

    const depth = depths.get(canonicalPath(file)) ?? 0

    const text = readText(file)

    if (text === undefined) continue

    const { modules, references } = programImports(text, file)
    const next: Resolved[] = [
      ...modules.flatMap(({ specifier, usage, typeReference }): Resolved[] => {
        try {
          const mode = importIsEsm(ts, options, file, usage) ? esmMode : commonjsMode

          // A `/// <reference types>` directive is a type reference, resolved as TypeScript resolves those.
          if (typeReference === true) {
            if (typeof resolveReference !== 'function') return []

            const result: unknown = resolveReference(specifier, file, options, ts.sys, undefined, undefined, mode)

            return isRecord(result) ? resolvedFile(result.resolvedTypeReferenceDirective) : []
          }

          const result: unknown = resolveName(specifier, file, options, ts.sys, undefined, undefined, mode)

          return isRecord(result) ? resolvedFile(result.resolvedModule) : []
        } catch {
          return []
        }
      }),
      ...references.map(path => ({ path: resolve(dirname(file), path), external: false }))
    ]

    for (const { path: entry, external } of next) {
      const path = canonicalPath(resolve(entry))
      // Past the JavaScript limit every depth reads alike, so a file is reached again at most a few times.
      const reached = Math.min(external ? depth + 1 : depth, jsDepth + 1)
      const known = depths.get(path)

      if ((known !== undefined && known <= reached) || !followed(path, external, reached) || !existsSync(path)) continue

      depths.set(path, reached)
      queue.push(path)

      if (inRepo(path)) found.add(path)
    }
  }

  return { files: found, complete }
}

/**
 * The files of the type packages a program loads by itself: its `types`, with `*` and the default
 * for the TypeScript major (see `typeDirectiveNames`), each resolved as TypeScript resolves the
 * program's automatic type references, from the tsconfig's folder with no resolution mode.
 */
const automaticTypeFiles = (ts: TypeScriptApi, config: string, options: unknown): string[] => {
  const resolveReference = ts.resolveTypeReferenceDirective

  if (typeof resolveReference !== 'function' || !isRecord(options)) return []

  const types = Array.isArray(options.types)
    ? options.types.filter((entry: unknown): entry is string => typeof entry === 'string')
    : undefined
  const typeRoots = Array.isArray(options.typeRoots)
    ? options.typeRoots.filter((entry: unknown): entry is string => typeof entry === 'string')
    : ancestors(dirname(config)).map(dir => join(dir, 'node_modules', '@types'))
  const major = Number.parseInt(typeof ts.version === 'string' ? ts.version : '7', 10)
  const containing = join(dirname(config), '__inferred type names__.ts')

  return typeDirectiveNames(types, typeRoots, major).flatMap(name => {
    try {
      const result: unknown = resolveReference(name, containing, options, ts.sys)
      const found =
        isRecord(result) && isRecord(result.resolvedTypeReferenceDirective)
          ? result.resolvedTypeReferenceDirective.resolvedFileName
          : undefined

      return typeof found === 'string' ? [found] : []
    } catch {
      return []
    }
  })
}

/** The tsconfig a project reference points at: the file itself, or the tsconfig.json in its folder. */
const referenceConfig = (path: string): string => (path.endsWith('.json') ? path : join(path, 'tsconfig.json'))

/**
 * Every file the tsconfig at `path` and the projects it references include, as absolute paths with
 * forward slashes. Undefined when TypeScript cannot read one of them. Incomplete when a walk of the
 * imports stopped at its limit, or a reference lay past `MAX_REFERENCE_DEPTH`: a file missing from
 * the set may still be in a program.
 */
const projectFiles = (ts: TypeScriptApi, path: string, root: string): Walk | undefined => {
  const files = new Set<string>()
  const seen = new Set<string>()
  let complete = true
  const visit = (config: string, depth: number): boolean => {
    if (seen.has(config)) return true

    // A project past the depth pawl follows may include a root config, so the walk cannot tell.
    if (depth > MAX_REFERENCE_DEPTH) {
      complete = false

      return true
    }

    seen.add(config)

    if (!existsSync(config)) return true

    const read = ts.readConfigFile(config, readText)

    if (!isRecord(read) || read.error !== undefined) return false

    const parsed = ts.parseJsonConfigFileContent(read.config, ts.sys, dirname(config), undefined, config)

    if (!isRecord(parsed) || !Array.isArray(parsed.fileNames)) return false

    const named = parsed.fileNames.filter((file: unknown): file is string => typeof file === 'string')
    // The type packages the program loads by itself are inputs too, as `types: ['custom']` is.
    const roots = [...named, ...automaticTypeFiles(ts, config, parsed.options)]

    for (const file of roots) files.add(canonicalPath(resolve(file)))

    // A file a root file imports is in the program too, as `src/index.ts` importing `../vite.config.ts`.
    // Under `noResolve` TypeScript adds no file through an import or a reference: only the roots are in.
    if (!(isRecord(parsed.options) && parsed.options.noResolve === true)) {
      const walk = importedFiles(ts, roots, parsed.options, root)

      for (const file of walk.files) files.add(file)

      complete &&= walk.complete
    }

    const references = Array.isArray(parsed.projectReferences) ? parsed.projectReferences : []

    return references.every(
      (reference: unknown) =>
        !isRecord(reference) ||
        typeof reference.path !== 'string' ||
        visit(referenceConfig(resolve(dirname(config), reference.path)), depth + 1)
    )
  }

  if (!visit(path, 0)) return undefined

  return { files, complete }
}

/** Where the root config files stand against the TypeScript projects, as names relative to the root. */
export interface RootConfigs {
  /** In no TypeScript project. */
  outside: string[]
  /**
   * Not reached before the walk of a program's imports stopped at its limit: maybe in a program,
   * maybe not. typescript-eslint refuses a default-project file a program also has, and cannot
   * parse a file in neither, so ESLint lints these without type information.
   */
  undecided: string[]
}

const NONE: RootConfigs = { outside: [], undecided: [] }

/**
 * The config tsserver, and so typescript-eslint's project service, takes for a file at the root:
 * the root's tsconfig.json, else its jsconfig.json. TypeScript reads a jsconfig.json with its own
 * defaults, `allowJs` among them, from the file's name.
 */
const rootProject = (root: string): string => {
  const tsconfig = join(root, 'tsconfig.json')
  const jsconfig = join(root, 'jsconfig.json')

  return !existsSync(tsconfig) && existsSync(jsconfig) ? jsconfig : tsconfig
}

/**
 * The root config files that no TypeScript project includes. The project service looks for each
 * file's nearest config as tsserver does: at the root, its tsconfig.json, or its jsconfig.json when
 * there is none (see `rootProject`), and the projects that one references.
 * None when the project's TypeScript cannot answer, so no file is handed to the default project that
 * a tsconfig also includes, which typescript-eslint refuses. TypeScript is looked up from the root,
 * then from each of `others`.
 */
export const outsideTsconfig = async (root: string, others: readonly string[] = []): Promise<RootConfigs> => {
  if (rootConfigFiles(root).length === 0) return NONE

  return outsideWith(root, (await importVia(root, others, 'typescript')).module)
}

/** The root config files outside every TypeScript project, as `outsideTsconfig` finds them with a loaded TypeScript. */
const outsideWith = (root: string, typescript: unknown): RootConfigs => {
  const candidates = rootConfigFiles(root)

  if (candidates.length === 0 || !isTypeScriptApi(typescript)) return NONE

  const walk = projectFiles(typescript, rootProject(root), root)

  if (!walk) return NONE

  const missing = candidates.filter(name => !walk.files.has(canonicalPath(resolve(root, name))))

  // A file the walk never reached may be imported by one it did not read, so it is not known to be outside.
  return walk.complete ? { outside: missing, undecided: [] } : { outside: [], undecided: missing }
}

/**
 * `outsideTsconfig` without waiting, for an engine's inspection: the project's TypeScript is
 * required from the root, as Node would load it there. None when it cannot be loaded.
 */
export const outsideTsconfigSync = (root: string): RootConfigs => {
  if (rootConfigFiles(root).length === 0) return NONE

  try {
    return outsideWith(root, createRequire(join(root, 'package.json'))('typescript'))
  } catch {
    return NONE
  }
}

/** How ESLint reads the root config files no TypeScript project is known to include. */
export interface DefaultProjectSplit {
  /** Handed to typescript-eslint's default project. */
  allow: string[]
  /** In no tsconfig, past the default project's limit: linted without type information. */
  untyped: string[]
  /** Not known to be in a tsconfig or not (see `RootConfigs`): linted without type information. */
  undecided: string[]
}

/**
 * The files the default project takes, the ones past its limit, and the ones pawl could not place.
 * The files the policy ignores are left out first, as ESLint never reads them, so they take none of
 * the default project's places.
 */
export const splitDefaultProject = (configs: RootConfigs, ignored: (file: string) => boolean): DefaultProjectSplit => {
  const outside = configs.outside.filter(file => !ignored(file))

  return {
    allow: outside.slice(0, DEFAULT_PROJECT_LIMIT),
    untyped: outside.slice(DEFAULT_PROJECT_LIMIT),
    undecided: configs.undecided.filter(file => !ignored(file))
  }
}
