/** The command line: the help text, the options, and reading and checking their values. */

import type { parseArgs } from 'node:util'
import { OUTPUT_FORMATS, type OutputFormat } from '../check/output.ts'
import type { Style } from '../utils/terminal.ts'
import { closest } from '../utils/text.ts'
import { VERSION } from '../version.ts'

interface HelpRow {
  term: string
  /** One line per line of the help. */
  text: readonly string[]
}

interface HelpSection {
  title: string
  /** The commands the section is about. Empty means every command. */
  commands: readonly string[]
  rows: readonly HelpRow[]
}

const row = (term: string, ...text: string[]): HelpRow => ({ term, text })

/** Every command, with its arguments, and what it does. */
const COMMAND_ROWS: readonly HelpRow[] = [
  row('init', 'Set up this repo'),
  row('check [files]', 'Lint, check formatting and apply the ratchet'),
  row('fix [files]', 'Apply safe fixes and format'),
  row('sync', 'Rewrite engine config files from the policy'),
  row('upgrade', 'Install the tool versions this pawl works with, then sync'),
  row('add <pack...>', 'Switch on optional packs and install their ESLint plugins'),
  row('migrate', 'Turn an existing ESLint config into a pawl policy, then set up'),
  row('baseline', 'Accept the current findings as the baseline'),
  row('explain <rule>', 'Show what a rule does and its level here'),
  row('doctor', 'Check the setup and the tool versions')
]

const SECTIONS: readonly HelpSection[] = [
  {
    title: 'Options for check and fix',
    commands: ['check', 'fix'],
    rows: [
      row(
        '--changed',
        'Only files changed against HEAD, plus untracked ones',
        "(every file outside a git repository, and the commit's files in its hooks)"
      ),
      row('--since <ref>', 'Only files changed since the branch left <ref>, such as origin/main'),
      row(
        '--scope <scope>',
        'all (default), or root: only files outside every workspace package,',
        'such as root scripts and config, which need no package built first'
      ),
      row('--format <kind>', 'pretty, agent, editor, github, sarif or json (see Output below)'),
      row('--ci', 'Also fail when the setup has drifted from the policy'),
      row('--max-warnings <n>', 'Fail when there are more than n new warnings'),
      row('--verbose', 'Show the engine commands that ran'),
      row('--eslint-cache', 'Opt in to .pawl/eslint-cache.json (checks only; fixes remain uncached)'),
      row(
        '--hook',
        "For a coding agent's hooks: after an edit, when it stops, and before",
        "each tool. Reads the event and the files from the hook's input, and",
        'answers in the shape that agent reads back'
      )
    ]
  },
  {
    title: 'Options for doctor',
    commands: ['doctor'],
    rows: [row('--format <kind>', 'pretty (default) or json')]
  },
  {
    title: 'Options for init',
    commands: ['init', 'migrate'],
    rows: [
      row('--mode <mode>', 'auto (default), keep or biome'),
      row('--engine <name>', 'The linter: biome, oxlint or eslint'),
      row('--formatter <name>', 'The formatter: biome or prettier'),
      row('--packs <a,b>', 'Optional packs to switch on'),
      row('--yes', 'Accept the plan without asking (also for migrate)'),
      row('--dry-run', 'Show the plan and change nothing (also for add, migrate, sync and upgrade)'),
      row('--workflow', 'Add a GitHub Actions workflow'),
      row(
        '--agents',
        'Set up coding agents: hooks that fix each edit and report what is left',
        '(Claude Code; Cursor, Codex and Copilot where the repo uses them),',
        'instructions in AGENTS.md that Claude Code and Gemini CLI also read,',
        'and a pawl skill'
      ),
      row('--hooks', 'Add a pre-commit hook that checks changed files'),
      row('--no-baseline', 'Do not record existing findings; check keeps reporting them'),
      row('--no-editor', 'Skip editor settings and tasks'),
      row('--no-install', 'Do not run the package manager (also for add and upgrade)')
    ]
  },
  {
    title: 'Options for sync',
    commands: ['sync'],
    rows: [row('--dry-run', 'Show which generated files would change')]
  },
  {
    title: 'Options for add',
    commands: ['add'],
    rows: [
      row('--dry-run', 'Show the policy edits and package installation command'),
      row('--no-install', 'Write the dependencies to package.json and skip installation')
    ]
  },
  {
    title: 'Options for upgrade',
    commands: ['upgrade'],
    rows: [
      row('--dry-run', 'Show the tools it would install and change nothing'),
      row('--no-install', 'Do not run the package manager; only sync the config files')
    ]
  },
  {
    title: 'Options for migrate (it also takes the options for init)',
    commands: ['migrate'],
    rows: [
      row('--format markdown', 'Print the full migration report with --dry-run'),
      row('--keep-config', 'Write the policy and leave the ESLint config file alone'),
      row('--extends <policy>', 'Build on a policy package or file, and carry over only what differs from it'),
      row('--existing-files-only', 'Compare rules on files in the project and skip stand-ins for future files'),
      row('--adopt-standard', "Take pawl's levels where pawl runs the rule too; keep only what pawl would not enforce")
    ]
  },
  {
    title: 'Output',
    commands: ['check', 'fix'],
    rows: [
      row(
        'pretty',
        'For people: each finding with its code and its fix. The default,',
        'except for a coding agent and in GitHub Actions'
      ),
      row(
        'agent',
        'For coding agents: one JSON line per finding, nothing when all is well.',
        'The default when a coding agent runs pawl, in GitHub Actions too'
      ),
      row(
        'editor',
        'For code editors: file:line:col: error: message [rule], the lines',
        'problem matchers, Vim and Emacs read'
      ),
      row(
        'github',
        'For GitHub Actions: annotations that put each finding on its line in',
        'the pull request, then the plain report for the log. The default in',
        'a GitHub Actions job'
      ),
      row('sarif', 'SARIF 2.1.0 for code scanning, such as GitHub code scanning'),
      row('json', 'The whole result as one document, for CI and other tools'),
      row('PAWL_AGENT=0|1', 'Say whether a coding agent is running pawl, when the guess is wrong'),
      row('PAWL_FORMAT', 'The format when --format is not given, for programs that read pawl'),
      row('NO_COLOR', 'No colors. FORCE_COLOR=1 keeps them in a pipe')
    ]
  }
]

const GLOBAL_ROWS: readonly HelpRow[] = [row('-h, --help', 'Show this help'), row('-v, --version', 'Show the version')]

/** Runs to copy, for the help of one command. */
const EXAMPLES: Readonly<Record<string, readonly string[]>> = {
  init: ['pawl init', 'pawl init --yes --agents --hooks', 'pawl init --engine oxlint --formatter prettier'],
  check: [
    'pawl check',
    'pawl check --changed',
    'pawl check --since origin/main --ci',
    'pawl check --scope root',
    'pawl check --format editor'
  ],
  fix: ['pawl fix', 'pawl fix src/index.ts', 'pawl fix --changed', 'pawl fix --scope root'],
  add: ['pawl add react', 'pawl add react unicorn --dry-run'],
  migrate: ['pawl migrate --dry-run', 'pawl migrate --extends @acme/pawl-policy'],
  explain: ['pawl explain no-console', 'pawl explain biome:suspicious/noDebugger'],
  doctor: ['pawl doctor', 'pawl doctor --format json'],
  upgrade: ['pawl upgrade --dry-run', 'pawl upgrade']
}

/** The names of the commands, as typed after `pawl`. */
export const COMMAND_NAMES: readonly string[] = COMMAND_ROWS.map(entry => entry.term.split(' ')[0] as string)

const TERM_WIDTH = 22

/**
 * The help, for every command or for one. With a style the help is drawn for a person, with
 * colors; without one it is plain text, laid out the same.
 */
export const helpText = (command?: string, style?: Style): string => {
  const paint = (paint: keyof Style, text: string): string =>
    style ? (style[paint] as (text: string) => string)(text) : text
  const known = command !== undefined && COMMAND_NAMES.includes(command)
  const rows = (entries: readonly HelpRow[], termPaint: keyof Style, prefix = ''): string[] =>
    entries.flatMap(({ term, text }) => {
      const [first = '', ...rest] = text
      const label = `${prefix}${term}`
      // A command's arguments step back from its name: "check" stands out, "[files]" does not.
      const space = term.indexOf(' ')
      const shown =
        termPaint === 'accent' && space > 0
          ? `${paint(termPaint, `${prefix}${term.slice(0, space)}`)}${paint('dim', term.slice(space))}`
          : paint(termPaint, label)

      return [
        `  ${shown}${' '.repeat(Math.max(2, TERM_WIDTH - label.length))}${first}`,
        ...rest.map(line => `${' '.repeat(TERM_WIDTH + 2)}${line}`)
      ]
    })
  const title = (text: string): string => paint('bold', text)
  const lines = style
    ? [`${style.accentBadge(' pawl ')} ${style.dim(VERSION)}`, 'Fast guardrails for AI-written code.', '']
    : [`pawl ${VERSION}`, 'Fast guardrails for AI-written code.', '']

  if (known) {
    const entry = COMMAND_ROWS.find(each => each.term.split(' ')[0] === command) as HelpRow

    lines.push(title('Usage'), `  ${paint('accent', `pawl ${entry.term}`)}  ${entry.text.join(' ')}`, '')
  } else if (style) {
    // A person gets the commands first, and the options of one command when they ask for it.
    lines.push(title('Usage'), `  pawl ${paint('accent', '<command>')} [options]`, '', title('Commands'))
    lines.push(...rows(COMMAND_ROWS, 'accent'), '')
  } else {
    lines.push(title('Usage'), ...rows(COMMAND_ROWS, 'accent', 'pawl '), '')
  }

  for (const section of SECTIONS) {
    if (known ? !section.commands.includes(command) : style !== undefined) continue

    lines.push(title(section.title), ...rows(section.rows, 'cyan'), '')
  }

  const examples = known ? EXAMPLES[command] : undefined

  if (examples) lines.push(title('Examples'), ...examples.map(example => `  ${paint('dim', '$')} ${example}`), '')

  if (style && !known) {
    lines.push(
      `Run ${paint('bold', 'pawl <command> --help')} for the options of a command. A coding agent that runs pawl`,
      `gets output made for it, and editors get ${paint('bold', '--format editor')}.`,
      ''
    )
  }

  lines.push(...(style ? [title('Options')] : []), ...rows(GLOBAL_ROWS, 'cyan'))

  if (style) lines.push('', `${style.dim('Docs')}  ${style.underline('https://pawl.santi020k.com')}`)

  return `${lines.join('\n')}\n`
}

export const OPTIONS = {
  changed: { type: 'boolean' },
  since: { type: 'string' },
  scope: { type: 'string' },
  format: { type: 'string' },
  ci: { type: 'boolean' },
  'max-warnings': { type: 'string' },
  verbose: { type: 'boolean' },
  'eslint-cache': { type: 'boolean' },
  hook: { type: 'boolean' },
  mode: { type: 'string' },
  yes: { type: 'boolean', short: 'y' },
  'dry-run': { type: 'boolean' },
  workflow: { type: 'boolean' },
  agents: { type: 'boolean' },
  hooks: { type: 'boolean' },
  engine: { type: 'string' },
  formatter: { type: 'string' },
  packs: { type: 'string' },
  'no-baseline': { type: 'boolean' },
  'no-editor': { type: 'boolean' },
  'no-install': { type: 'boolean' },
  'keep-config': { type: 'boolean' },
  'existing-files-only': { type: 'boolean' },
  'adopt-standard': { type: 'boolean' },
  extends: { type: 'string' },
  help: { type: 'boolean', short: 'h' },
  version: { type: 'boolean', short: 'v' }
} as const

export type Flags = ReturnType<typeof parseArgs<{ options: typeof OPTIONS; allowPositionals: true }>>['values']

export class UsageError extends Error {}

/** Refuse a write when the caller asked for a preview or a narrower scope the command cannot honour. */
export const validateWriteScope = (command: string, args: readonly string[], flags: Flags): void => {
  if (flags['dry-run'] && !['init', 'migrate', 'sync', 'add', 'upgrade'].includes(command))
    throw new UsageError(`"pawl ${command}" does not support --dry-run. Run "pawl check" to inspect findings.`)

  const scoped = flags.changed || flags.since !== undefined || flags.scope !== undefined
  if (command === 'baseline' && (args.length > 0 || scoped))
    throw new UsageError('"pawl baseline" records the whole project. Run "pawl check" to inspect a subset of files.')

  if (
    ['init', 'migrate', 'add', 'sync', 'upgrade'].includes(command) &&
    (scoped || (command !== 'add' && args.length > 0))
  )
    throw new UsageError(
      `"pawl ${command}" applies to the whole project. Run "pawl check" to inspect a subset of files.`
    )
}

/** The value of --format, or the default for whoever runs pawl when it is not given. */
export const outputFormat = (flags: Flags, fallback: OutputFormat = 'pretty'): OutputFormat => {
  const kind = flags.format ?? fallback

  if (!OUTPUT_FORMATS.includes(kind as OutputFormat)) {
    const near = closest(kind, OUTPUT_FORMATS)

    throw new UsageError(
      `Unknown format "${kind}". ${near ? `Did you mean "${near}"? ` : ''}Use ${orList(OUTPUT_FORMATS)}.`
    )
  }

  return kind as OutputFormat
}

/**
 * The format `PAWL_FORMAT` asks for, for a program that runs pawl and reads what it prints, such as
 * Quality, which can set it to `editor`. Undefined when it is not set. `--format` still wins.
 */
export const formatFromEnv = (env: Readonly<Record<string, string | undefined>>): OutputFormat | undefined => {
  const value = env.PAWL_FORMAT

  if (value === undefined || value.trim() === '') return undefined

  const kind = value.trim()

  if (!OUTPUT_FORMATS.includes(kind as OutputFormat))
    throw new UsageError(`PAWL_FORMAT is "${kind}". Use ${orList(OUTPUT_FORMATS)}.`)

  return kind as OutputFormat
}

/** A command name that is not one, with the command that was probably meant. */
export const unknownCommand = (command: string): UsageError => {
  const near = closest(command, COMMAND_NAMES)

  return new UsageError(
    `Unknown command "${command}".${near ? ` Did you mean "pawl ${near}"?` : ''} Run "pawl --help".`
  )
}

/**
 * The error of node:util's parseArgs, said as pawl says it, with the option that was probably
 * meant. Anything else is returned as it is.
 */
export const usageFrom = (error: unknown): unknown => {
  const code = (error as { code?: string } | undefined)?.code
  const message = error instanceof Error ? error.message : ''

  if (code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION') {
    const option = /'(-[^']*)'/.exec(message)?.[1] ?? ''
    const near = closest(
      option.replace(/^-+/, ''),
      Object.keys(OPTIONS).filter(name => !name.startsWith('no-') || option.startsWith('--no-'))
    )

    return new UsageError(
      `Unknown option "${option}".${near ? ` Did you mean "--${near}"?` : ''} Run "pawl --help" for the options.`
    )
  }

  if (code === 'ERR_PARSE_ARGS_INVALID_OPTION_VALUE') {
    const option = /'(--?[\w-]+)/.exec(message)?.[1]

    if (option && message.includes('argument missing')) return new UsageError(`${option} takes a value.`)

    return new UsageError(message)
  }

  if (code === 'ERR_PARSE_ARGS_UNEXPECTED_POSITIONAL') return new UsageError(message)

  return error
}

/** The value of --max-warnings: a whole number, zero or more. */
export const maxWarnings = (flags: Flags): number | undefined => {
  const value = flags['max-warnings']

  if (value === undefined) return undefined

  if (!/^\d+$/.test(value)) throw new UsageError(`--max-warnings takes a whole number, such as 0. Got "${value}".`)

  return Number(value)
}

/** The value of --since: a git ref, on its own, since it names the files to check. */
export const sinceRef = (flags: Flags, files: readonly string[]): string | undefined => {
  const ref = flags.since

  if (ref === undefined) return undefined

  if (ref.trim().length === 0) throw new UsageError('--since takes a git ref, such as origin/main.')

  if (flags.changed === true) throw new UsageError('Use --since or --changed, not both.')

  if (files.length > 0) throw new UsageError('Use --since or a list of files, not both.')

  return ref
}

/**
 * True when the `CI` environment variable says this is a CI run. Most services set it to `true`,
 * some to `1` or `True`; only an empty value, `0` and `false` mean no.
 */
export const inCi = (value: string | undefined): boolean =>
  value !== undefined && !['', '0', 'false'].includes(value.trim().toLowerCase())

/** The packs a comma-separated flag names, such as `--packs react,unicorn`. */
export const packList = (value: string | undefined): string[] =>
  (value ?? '')
    .split(',')
    .map(name => name.trim())
    .filter(Boolean)

/** "a", "a or b", "a, b or c". */
const orList = (items: readonly string[]): string =>
  items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} or ${items.at(-1)}`

/** A flag's value when it is one of `allowed`; a usage error otherwise. */
export const oneOf = <T extends string>(
  value: string | undefined,
  allowed: readonly T[],
  flag: string
): T | undefined => {
  if (value === undefined) return undefined

  if (!allowed.includes(value as T)) throw new UsageError(`Unknown ${flag} "${value}". Use ${orList(allowed)}.`)

  return value as T
}

/** The scopes `--scope` takes. */
export const CHECK_SCOPES = ['all', 'root'] as const

/** The value of --scope: every file, the default, or only those outside every workspace package. */
export const checkScope = (flags: Flags): (typeof CHECK_SCOPES)[number] | undefined =>
  oneOf(flags.scope, CHECK_SCOPES, '--scope')

/**
 * Refuse what does not go with --hook: the hook's input names the files, and the agent reads
 * pawl's answer in its own shape.
 */
export const assertHookFlags = (flags: Flags, files: readonly string[]): void => {
  const clash = [
    files.length > 0 ? 'a list of files' : '',
    flags.changed === true ? '--changed' : '',
    flags.since === undefined ? '' : '--since',
    flags.scope === undefined ? '' : '--scope',
    flags.format === undefined ? '' : '--format'
  ].filter(Boolean)

  if (clash.length > 0) {
    throw new UsageError(
      `--hook reads the files from the hook's input and answers in the agent's own shape. Leave out ${orList(clash)}.`
    )
  }
}
