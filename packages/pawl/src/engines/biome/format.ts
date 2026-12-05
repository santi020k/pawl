import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { availableParallelism } from 'node:os'
import { dirname, extname, relative, resolve } from 'node:path'
import { findProjectRoot } from '../../policy/load.ts'
import { toPosix } from '../../utils/fs.ts'
import { isRecord } from '../../utils/json.ts'
import { resolveBin } from '../engine.ts'
import { BIOME_VERSION } from './config.ts'
import { BIOME_EXTENSIONS, FORMATTER_OFF_BY_DEFAULT } from './files.ts'
import { BIOME_BIN, biomeVersion } from './run.ts'

/** One file to format: where it goes, which picks its language and the config's rules for it, and its text. */
export interface FormatFileInput {
  /** The path the file is written to: absolute, or relative to `root` when given, else to the current folder. */
  path: string
  content: string
}

export interface FormatFileOptions {
  /**
   * The project whose Biome config formats every file. By default each file's own project, as
   * `findProjectRoot` finds it: the nearest folder with a pawl config, else with a package.json.
   */
  root?: string
  /** How many Biome processes run at once. The number of CPUs by default. */
  concurrency?: number
}

/** A program and the arguments that come before Biome's own. */
interface BiomeCommand {
  file: string
  args: string[]
}

/** True on Linux with musl instead of glibc, where Biome ships a separate binary. */
const isMusl = (): boolean => {
  if (process.platform !== 'linux') return false

  const report: unknown = process.report.getReport()
  const header = isRecord(report) ? report.header : undefined

  return !(isRecord(header) && typeof header.glibcVersionRuntime === 'string')
}

/** The projects already warned about their Biome version, once per process. */
const warned = new Set<string>()

/**
 * The native Biome binary beside the package the project would run, which saves starting Node for
 * every file, or Biome's own Node launcher where there is no such binary.
 */
const biomeCommand = (root: string): BiomeCommand => {
  const launcher = resolveBin(root, BIOME_BIN)
  const installed = biomeVersion(root)

  // Another Biome may format differently from the one pawl's check runs, so the output would not pass it.
  if (launcher && installed !== undefined && installed !== BIOME_VERSION && !warned.has(root)) {
    warned.add(root)
    process.emitWarning(
      `${root} has @biomejs/biome ${installed}, but pawl works with ${BIOME_VERSION}, so formatted output may not pass "pawl check". Run "pawl upgrade".`,
      { code: 'PAWL_BIOME_VERSION' }
    )
  }

  if (!launcher) {
    throw new Error(
      `Biome is not installed in ${root}, so pawl cannot format. Add @biomejs/biome@${BIOME_VERSION} with your package manager.`
    )
  }

  const native = `@biomejs/cli-${process.platform}-${process.arch}${isMusl() ? '-musl' : ''}/biome${process.platform === 'win32' ? '.exe' : ''}`

  try {
    return { file: createRequire(launcher).resolve(native), args: [] }
  } catch {
    return { file: process.execPath, args: [launcher] }
  }
}

/** Biome's report, shortened to what says why it could not format. */
const reason = (output: string): string => {
  const text = output.trim()

  return text.length > 4000 ? `${text.slice(0, 4000)}...` : text
}

/** What Biome says when the project's config switches off the formatter for a file's language. */
const FORMATTER_DISABLED = 'formatter is currently disabled'

const runFormat = (command: BiomeCommand, root: string, path: string, content: string): Promise<string> =>
  new Promise((resolvePromise, reject) => {
    const failed = (detail: string): Error => new Error(`Biome could not format ${path}:\n${reason(detail)}`.trim())
    const child = spawn(command.file, [...command.args, 'format', '--colors=off', `--stdin-file-path=${path}`], {
      cwd: root,
      env: { ...process.env, FORCE_COLOR: '0', NO_COLOR: '1' },
      stdio: ['pipe', 'pipe', 'pipe']
    })
    const stdout: Buffer[] = []
    const stderr: Buffer[] = []

    child.stdout.on('data', (chunk: Buffer) => stdout.push(chunk))
    child.stderr.on('data', (chunk: Buffer) => stderr.push(chunk))
    child.on('error', cause => reject(failed(cause.message)))
    child.on('close', code => {
      const out = Buffer.concat(stdout).toString('utf8')

      const errors = Buffer.concat(stderr).toString('utf8')

      if (code === 0) resolvePromise(out)
      // Biome formats HTML only where biome.json switches its formatter on; elsewhere the text is left alone.
      else if (FORMATTER_OFF_BY_DEFAULT.has(extname(path).toLowerCase()) && errors.includes(FORMATTER_DISABLED))
        resolvePromise(content)
      else reject(failed(errors || out || `Biome exited with code ${code}.`))
    })
    // A Biome that has gone already closes stdin under the write; the exit code says why.
    child.stdin.on('error', () => undefined)
    child.stdin.end(content)
  })

/**
 * Format the text of several files as Biome would leave them in this project, with the Biome config
 * pawl wrote for the policy: its style, and each file's language by its path. For code generators,
 * so what they write needs no formatting run after it. Gives the files back in the same order. A file
 * Biome does not format, such as Markdown or Swift, comes back as it is, and so does HTML unless
 * biome.json switches Biome's HTML formatter on. Uses the Biome the project
 * installed, and warns once when its version is not the one pawl pins. Rejects when Biome is not
 * installed, or with the path of the first file Biome could not format, such as one that does not parse.
 */
export const formatFiles = async (
  files: readonly FormatFileInput[],
  options: FormatFileOptions = {}
): Promise<FormatFileInput[]> => {
  // A relative path is from the root given, or else from the current folder.
  const absolute = (path: string): string => resolve(options.root ?? process.cwd(), path)
  const projectRoots = new Map<string, string>()
  // Without a root, each file is formatted by the project it belongs to, found once per folder.
  const rootOf = (path: string): string => {
    if (options.root !== undefined) return resolve(options.root)

    const dir = dirname(absolute(path))
    const known = projectRoots.get(dir)

    if (known !== undefined) return known

    const found = resolve(findProjectRoot(dir))

    projectRoots.set(dir, found)

    return found
  }
  const formatted: FormatFileInput[] = files.map(file => ({ ...file }))
  const pending = files.flatMap((file, index) =>
    BIOME_EXTENSIONS.has(extname(file.path).toLowerCase()) ? [{ index, file, root: rootOf(file.path) }] : []
  )

  if (pending.length === 0) return formatted

  // Every project's Biome is found before any file is formatted, so a missing one fails at once.
  const commands = new Map<string, BiomeCommand>()

  for (const { root } of pending) {
    if (!commands.has(root)) commands.set(root, biomeCommand(root))
  }

  const concurrency = Math.max(1, Math.min(options.concurrency ?? availableParallelism(), pending.length))
  let next = 0

  const worker = async (): Promise<void> => {
    for (let item = pending[next++]; item !== undefined; item = pending[next++]) {
      const { index, file, root } = item
      const command = commands.get(root)

      if (!command) continue

      // The path Biome is told, relative to the root with forward slashes, so the config's patterns apply to it.
      const path = toPosix(relative(root, absolute(file.path)))

      formatted[index] = { path: file.path, content: await runFormat(command, root, path, file.content) }
    }
  }

  await Promise.all(Array.from({ length: concurrency }, worker))

  return formatted
}

/** Format one file's text as Biome would leave it in this project. See `formatFiles`. */
export const formatFile = async (path: string, content: string, options: FormatFileOptions = {}): Promise<string> => {
  const [file] = await formatFiles([{ path, content }], options)

  return file?.content ?? content
}
