import { scopedName } from '../../catalog/rules.ts'
import { projectPath } from '../../project/files.ts'
import { toolkitRoots } from '../../project/toolkit.ts'
import type { Finding } from '../../types.ts'
import { toPosix } from '../../utils/fs.ts'
import { isRecord } from '../../utils/json.ts'
import {
  binVersion,
  EngineError,
  type EngineRun,
  parseReport,
  type RunOptions,
  type RunResult,
  resolveBin,
  runChunked,
  runNode
} from '../engine.ts'
import { prepareEslintCache } from './cache.ts'
import {
  crashHint,
  eslintNodeOptions,
  excerpt,
  heapLimit,
  meaningful,
  outOfMemory,
  outOfMemoryMessage
} from './failure.ts'

interface EslintMessage {
  ruleId: string | null
  severity: number
  message: string
  line?: number
  column?: number
  fix?: unknown
}

interface EslintResult {
  filePath: string
  messages: EslintMessage[]
}

const BIN = { packageName: 'eslint', bin: 'eslint', fallback: 'bin/eslint.js' }

/** Where ESLint is looked up: the project, then the ESLint toolkit it has, as through its policy. */
const lookup = (root: string) => ({ ...BIN, alsoFrom: toolkitRoots(root) })

/** ESLint is installed in the project, or comes with its ESLint toolkit. Pawl never brings its own. */
export const eslintInstalled = (root: string): boolean => resolveBin(root, lookup(root)) !== undefined

/** The version of the ESLint that would run. */
export const eslintVersion = (root: string): string | undefined => binVersion(root, lookup(root))

// Zero is a position too: ESLint passes on a parse error's column as the parser counts it, and the
// YAML and GraphQL parsers count from 0. The finding moves it to 1.
const position = (value: unknown): boolean =>
  value === undefined || (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0)

const isMessage = (value: unknown): value is EslintMessage =>
  isRecord(value) &&
  (value.ruleId === null || typeof value.ruleId === 'string') &&
  (value.severity === 1 || value.severity === 2) &&
  typeof value.message === 'string' &&
  position(value.line) &&
  position(value.column) &&
  (value.fix === undefined ||
    (isRecord(value.fix) &&
      typeof value.fix.text === 'string' &&
      Array.isArray(value.fix.range) &&
      value.fix.range.length === 2 &&
      value.fix.range.every(
        (offset: unknown) => typeof offset === 'number' && Number.isSafeInteger(offset) && offset >= 0
      ) &&
      value.fix.range[0] <= value.fix.range[1]))

const isResult = (value: unknown): value is EslintResult => {
  if (
    !isRecord(value) ||
    typeof value.filePath !== 'string' ||
    value.filePath.length === 0 ||
    !Array.isArray(value.messages) ||
    !value.messages.every(isMessage)
  )
    return false
  return (
    (value.errorCount === undefined ||
      value.errorCount === value.messages.filter(message => message.severity === 2).length) &&
    (value.warningCount === undefined ||
      value.warningCount === value.messages.filter(message => message.severity === 1).length)
  )
}

const isReport = (value: unknown): value is EslintResult[] => Array.isArray(value) && value.every(isResult)

/**
 * The name of a message ESLint reports with no rule. An `eslint-disable` or `eslint-enable` comment
 * that switches nothing has its own, so it does not read as a file ESLint could not parse.
 */
const ruleless = (message: EslintMessage): string =>
  /^Unused eslint-(?:disable|enable) directive\b/.test(message.message) ? 'unused-disable-directive' : 'parse'

/**
 * The setup problem for an ESLint that could not lint: out of memory, a rule that crashed, or
 * whatever ESLint said, cut to its first lines so a stack trace does not bury the report.
 */
const eslintFailure = (
  output: string,
  command: string,
  nodeOptions: string | undefined,
  cause?: EngineError
): EngineError => {
  if (outOfMemory(output)) return new EngineError(outOfMemoryMessage(heapLimit(nodeOptions)), { command, cause })

  const hint = crashHint(output)

  return new EngineError([excerpt(output), ...(hint ? [hint] : [])].join('\n'), { command, cause })
}

/** Run the project's ESLint and turn its report into findings. */
export const runEslint = async ({
  root,
  files,
  write = false,
  eslintCache = false
}: RunOptions): Promise<EngineRun> => {
  const bin = resolveBin(root, lookup(root))

  if (!bin) {
    throw new EngineError('ESLint is not installed in this project. Add it with your package manager.', {
      command: 'eslint'
    })
  }

  const shown = write ? ['--fix'] : []
  const quiet = ['--format', 'json', '--no-warn-ignored', '--no-error-on-unmatched-pattern']

  const cache = eslintCache && !write ? prepareEslintCache(root) : undefined
  // Type-aware rules on a large project need more than Node's default heap.
  const heap = eslintNodeOptions()
  const env = heap === undefined ? undefined : { NODE_OPTIONS: heap }
  const nodeOptions = heap ?? process.env.NODE_OPTIONS

  try {
    const run = await runChunked(
      files,
      ['eslint', ...shown, ...(cache ? ['--cache'] : [])].join(' '),
      async targets => {
        const args = [...quiet, ...shown, ...(cache?.flags ?? []), ...targets]
        let result: RunResult

        try {
          result = await runNode(bin, args, root, 'eslint', [...shown, ...targets], env)
        } catch (error) {
          // A process a signal stopped, such as Node aborting when the heap runs out.
          if (!(error instanceof EngineError)) throw error

          if (meaningful(error.stderr))
            throw eslintFailure(`${error.message}\n${error.stderr}`, error.command, nodeOptions, error)

          // The system stops a process that takes too much memory without a word.
          if (error.signal === 'SIGABRT' || error.signal === 'SIGKILL')
            throw new EngineError(`${error.message} ${outOfMemoryMessage(heapLimit(nodeOptions), false)}`, {
              command: error.command,
              cause: error
            })

          throw error
        }

        // ESLint exits with 1 when it finds problems and with 2 when it could not lint; then what it said is the reason.
        if (result.code > 1) {
          const output = result.stderr.trim() || result.stdout.trim()

          if (!output) throw new EngineError(`ESLint exited with code ${result.code}.`, { command: result.command })

          throw eslintFailure(output, result.command, nodeOptions)
        }

        const results = parseReport(result, 'ESLint', '[', isReport)
        const hasErrors = results.some(entry => entry.messages.some(message => message.severity === 2))
        if ((result.code === 1) !== hasErrors) {
          throw new EngineError(
            'ESLint exit status disagrees with its JSON diagnostics; the check did not complete safely.',
            {
              command: result.command
            }
          )
        }
        const findings: Finding[] = []

        for (const { filePath, messages } of results) {
          const file = projectPath(root, filePath) ?? toPosix(filePath)

          for (const message of messages) {
            const own = ruleless(message)

            findings.push({
              file,
              line: Math.max(1, message.line ?? 1),
              column: Math.max(1, message.column ?? 1),
              engine: 'eslint',
              engineRule: message.ruleId ?? own,
              rule: message.ruleId ?? scopedName('eslint', own),
              severity: message.severity === 2 ? 'error' : 'warn',
              message: message.message,
              fixable: message.fix !== undefined
            })
          }
        }

        return findings
      }
    )

    cache?.finish()

    return run
  } catch (cause) {
    if (cause instanceof EngineError) throw cause

    throw new EngineError(
      'ESLint could not complete its report or cache safely. Run without --eslint-cache to diagnose the setup.',
      { command: 'eslint', cause }
    )
  } finally {
    cache?.dispose()
  }
}
