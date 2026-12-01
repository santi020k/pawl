import { existsSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { scopedName } from '../../catalog/rules.ts'
import { projectPath } from '../../project/files.ts'
import type { Finding } from '../../types.ts'
import { ancestors, toPosix } from '../../utils/fs.ts'
import { isRecord } from '../../utils/json.ts'
import {
  binVersion,
  EngineError,
  type EngineRun,
  parseReport,
  type RunOptions,
  resolveBin,
  runChunked,
  runNode
} from '../engine.ts'
import { oxlintCatalogName, resolveTsgolint } from './config.ts'

const BIN = { packageName: 'oxlint', bin: 'oxlint', fallback: 'bin/oxlint', besidePawl: true }

/** Oxlint is installed in the project, or beside pawl itself. */
export const oxlintInstalled = (root: string): boolean => resolveBin(root, BIN) !== undefined

/** The version of the Oxlint that would run. */
export const oxlintVersion = (root: string): string | undefined => binVersion(root, BIN)

interface OxlintDiagnostic {
  message: string
  code?: string | null
  severity: string
  filename?: string | null
  help?: string | null
  labels?: Array<{ span?: { line?: number; column?: number } | null }>
}

/** The diagnostic Oxlint gives when tsgolint cannot read the project's tsconfig. */
const TSCONFIG_ERROR = 'typescript(tsconfig-error)'

/**
 * The program Oxlint starts for tsgolint. The package's bin is a Node launcher for the binary of
 * the platform, and Windows cannot start a script, so name that binary, found the way the launcher
 * finds it. The launcher stays when the binary is not where it looks.
 */
export const tsgolintProgram = (entry: string): string => {
  const binary = `@oxlint-tsgolint/${process.platform}-${process.arch}/tsgolint${process.platform === 'win32' ? '.exe' : ''}`

  try {
    // From the launcher's real folder, as Node resolves it: package managers link packages in.
    return createRequire(realpathSync(entry)).resolve(binary)
  } catch (error) {
    if (isRecord(error) && (error.code === 'MODULE_NOT_FOUND' || error.code === 'ENOENT')) return entry

    throw error
  }
}

/**
 * Where to tell Oxlint to find tsgolint, or undefined when it finds it itself. Oxlint looks for
 * node_modules/.bin/tsgolint from the project up, and only there, so a copy it cannot see, as in
 * a layout without a .bin folder, has to be named.
 */
const tsgolintEnv = (root: string): Record<string, string> | undefined => {
  const bin = process.env.OXLINT_TSGOLINT_PATH === undefined ? resolveTsgolint(root) : undefined

  if (!bin) return undefined

  if (ancestors(root).some(dir => existsSync(join(dir, 'node_modules/.bin/tsgolint')))) return undefined

  return { OXLINT_TSGOLINT_PATH: tsgolintProgram(bin) }
}

/** Oxlint's rule name as it appears in a config: core rules bare, the rest as plugin/rule. */
const oxlintName = (scope: string, rule: string): string =>
  scope === 'eslint' ? rule : `${scope.replaceAll('_', '-')}/${rule}`

const toFinding = (root: string, diagnostic: OxlintDiagnostic): Finding => {
  // Oxlint reports a rule as "scope(rule)", such as "eslint(no-var)" or "typescript(no-explicit-any)".
  const match = /^([\w-]+)\((.+)\)$/.exec(diagnostic.code ?? '')
  const engineRule = match ? oxlintName(match[1] as string, match[2] as string) : (diagnostic.code ?? 'parse')
  const span = diagnostic.labels?.[0]?.span
  const rawFile = diagnostic.filename ?? ''
  const file = rawFile ? (projectPath(root, rawFile) ?? toPosix(rawFile)) : ''

  return {
    file,
    line: Math.max(1, span?.line ?? 1),
    column: Math.max(1, span?.column ?? 1),
    engine: 'oxlint',
    engineRule,
    rule: oxlintCatalogName(engineRule) ?? scopedName('oxlint', engineRule),
    severity: diagnostic.severity === 'error' ? 'error' : 'warn',
    message: diagnostic.message,
    fixable: false
  }
}

interface OxlintReport {
  diagnostics: OxlintDiagnostic[]
}

const isSpan = (value: unknown): boolean =>
  isRecord(value) &&
  (value.line === undefined ||
    (typeof value.line === 'number' && Number.isSafeInteger(value.line) && value.line >= 0)) &&
  (value.column === undefined ||
    (typeof value.column === 'number' && Number.isSafeInteger(value.column) && value.column >= 0))

const isLabel = (value: unknown): boolean =>
  isRecord(value) && (value.span === undefined || value.span === null || isSpan(value.span))

const isDiagnostic = (value: unknown): value is OxlintDiagnostic =>
  isRecord(value) &&
  typeof value.message === 'string' &&
  (value.severity === 'error' || value.severity === 'warning' || value.severity === 'advice') &&
  (value.code === undefined || value.code === null || typeof value.code === 'string') &&
  (value.filename === undefined || value.filename === null || typeof value.filename === 'string') &&
  (value.help === undefined || value.help === null || typeof value.help === 'string') &&
  (value.labels === undefined || (Array.isArray(value.labels) && value.labels.every(isLabel)))

const isReport = (value: unknown): value is OxlintReport =>
  isRecord(value) && Array.isArray(value.diagnostics) && value.diagnostics.every(isDiagnostic)

/** Run the project's Oxlint and turn its report into findings. */
export const runOxlint = async ({ root, files, write = false }: RunOptions): Promise<EngineRun> => {
  const bin = resolveBin(root, BIN)

  if (!bin) {
    throw new EngineError('Oxlint is not installed in this project. Add oxlint with your package manager.', {
      command: 'oxlint'
    })
  }

  const shown = write ? ['--fix'] : []

  return runChunked(files, ['oxlint', ...shown].join(' '), async targets => {
    const result = await runNode(
      bin,
      ['--format', 'json', '--no-error-on-unmatched-pattern', ...shown, ...targets],
      root,
      'oxlint',
      [...shown, ...targets],
      tsgolintEnv(root)
    )

    if (result.code > 1) {
      throw new EngineError(result.stderr.trim() || result.stdout.trim() || `Oxlint exited with code ${result.code}.`, {
        command: result.command
      })
    }

    const { diagnostics } = parseReport(result, 'Oxlint', '{', isReport)
    const tsconfig = diagnostics.find(diagnostic => diagnostic.code === TSCONFIG_ERROR)

    // tsgolint reports a tsconfig it cannot read as one diagnostic and then runs none of the rules
    // that need type information, so the check did not run in full.
    if (tsconfig) {
      throw new EngineError(
        [
          `Oxlint could not read ${tsconfig.filename ?? 'the tsconfig'}, so the rules that need type information did not run.`,
          [tsconfig.message, tsconfig.help].filter(Boolean).join(': ')
        ].join('\n'),
        { command: result.command }
      )
    }

    const hasErrors = diagnostics.some(diagnostic => diagnostic.severity === 'error')

    if ((result.code === 1) !== hasErrors) {
      throw new EngineError(
        'Oxlint exit status disagrees with its JSON diagnostics; the check did not complete safely.',
        { command: result.command }
      )
    }

    return diagnostics.map(diagnostic => toFinding(root, diagnostic))
  })
}
