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

/** How many files pawl reads following imports from a tsconfig's root files. */
const PROGRAM_FILE_LIMIT = 20_000

/**
 * The files of the repo a TypeScript program takes in through imports from its root files: each
 * module specifier and `/// <reference path>` the unbuilt check's scan finds (see `fileImports`),
 * resolved with the tsconfig's options in the mode TypeScript uses for that import (see
 * `importIsEsm`), followed when it lands in the repo outside node_modules. Up to
 * `PROGRAM_FILE_LIMIT` files, as absolute paths with forward slashes. Empty without the API.
 */
const importedFiles = (ts: TypeScriptApi, roots: readonly string[], options: unknown, root: string): Set<string> => {
  const found = new Set<string>()
  const resolveName = ts.resolveModuleName
  const resolveReference = ts.resolveTypeReferenceDirective

  if (typeof resolveName !== 'function') return found

  const esmMode = enumValue(ts.ModuleKind, 'ESNext', 99)
  const commonjsMode = enumValue(ts.ModuleKind, 'CommonJS', 1)
  // Every path in one canonical form, as the unbuilt check compares them: 8.3 names, separators and drive letters.
  const canonicalRoot = canonicalPath(root)
  const inRepo = (file: string): boolean => {
    const below = toPosix(relative(canonicalRoot, file))

    return !below.startsWith('../') && !isAbsolute(below) && !below.split('/').includes('node_modules')
  }
  const queue = [...roots]
  const seen = new Set(queue.map(file => canonicalPath(file)))

  for (const file of queue) {
    if (seen.size > PROGRAM_FILE_LIMIT) break

    const text = readText(file)

    if (text === undefined) continue

    const { modules, references } = fileImports(text, file)
    const next = [
      ...modules.flatMap(({ specifier, usage, typeReference }) => {
        try {
          const mode = importIsEsm(ts, options, file, usage) ? esmMode : commonjsMode

          // A `/// <reference types>` directive is a type reference, resolved as TypeScript resolves those.
          if (typeReference === true) {
            if (typeof resolveReference !== 'function') return []

            const result: unknown = resolveReference(specifier, file, options, ts.sys, undefined, undefined, mode)
            const reference =
              isRecord(result) && isRecord(result.resolvedTypeReferenceDirective)
                ? result.resolvedTypeReferenceDirective.resolvedFileName
                : undefined

            return typeof reference === 'string' ? [reference] : []
          }

          const result: unknown = resolveName(specifier, file, options, ts.sys, undefined, undefined, mode)
          const module = isRecord(result) && isRecord(result.resolvedModule) ? result.resolvedModule : undefined

          return typeof module?.resolvedFileName === 'string' ? [module.resolvedFileName] : []
        } catch {
          return []
        }
      }),
      ...references.map(path => resolve(dirname(file), path))
    ]

    for (const path of next.map(entry => canonicalPath(resolve(entry)))) {
      if (seen.has(path) || !inRepo(path) || !existsSync(path)) continue

      seen.add(path)
      found.add(path)
      queue.push(path)
    }
  }

  return found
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
 * forward slashes. Undefined when TypeScript cannot read one of them.
 */
const projectFiles = (ts: TypeScriptApi, path: string, root: string): Set<string> | undefined => {
  const files = new Set<string>()
  const seen = new Set<string>()
  const visit = (config: string, depth: number): boolean => {
    if (seen.has(config) || depth > MAX_REFERENCE_DEPTH) return true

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
    for (const file of importedFiles(ts, roots, parsed.options, root)) files.add(file)

    const references = Array.isArray(parsed.projectReferences) ? parsed.projectReferences : []

    return references.every(
      (reference: unknown) =>
        !isRecord(reference) ||
        typeof reference.path !== 'string' ||
        visit(referenceConfig(resolve(dirname(config), reference.path)), depth + 1)
    )
  }

  return visit(path, 0) ? files : undefined
}

/**
 * The root config files that no TypeScript project includes, as names relative to the root. The
 * project service looks for each file's nearest tsconfig.json: at the root, that is the root's own,
 * and the projects it references. Empty when the project's TypeScript cannot answer, so no file is
 * handed to the default project that a tsconfig also includes, which typescript-eslint refuses.
 * TypeScript is looked up from the root, then from each of `others`.
 */
export const outsideTsconfig = async (root: string, others: readonly string[] = []): Promise<string[]> => {
  if (rootConfigFiles(root).length === 0) return []

  return outsideWith(root, (await importVia(root, others, 'typescript')).module)
}

/** The root config files outside every TypeScript project, as `outsideTsconfig` finds them with a loaded TypeScript. */
const outsideWith = (root: string, typescript: unknown): string[] => {
  const candidates = rootConfigFiles(root)

  if (candidates.length === 0 || !isTypeScriptApi(typescript)) return []

  const files = projectFiles(typescript, join(root, 'tsconfig.json'), root)

  if (!files) return []

  return candidates.filter(name => !files.has(canonicalPath(resolve(root, name))))
}

/**
 * `outsideTsconfig` without waiting, for an engine's inspection: the project's TypeScript is
 * required from the root, as Node would load it there. Empty when it cannot be loaded.
 */
export const outsideTsconfigSync = (root: string): string[] => {
  if (rootConfigFiles(root).length === 0) return []

  try {
    return outsideWith(root, createRequire(join(root, 'package.json'))('typescript'))
  } catch {
    return []
  }
}

/** The files the default project takes, and the ones past its limit, which are linted untyped. */
export const splitDefaultProject = (files: readonly string[]): { allow: string[]; untyped: string[] } => ({
  allow: files.slice(0, DEFAULT_PROJECT_LIMIT),
  untyped: files.slice(DEFAULT_PROJECT_LIMIT)
})
