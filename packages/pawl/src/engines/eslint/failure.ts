/** The heap ESLint runs with, and what to say when it still runs out or crashes. */
import { totalmem } from 'node:os'
import { getHeapStatistics } from 'node:v8'
import { plural } from '../../utils/text.ts'

/** The smallest heap pawl gives ESLint, in MiB: about what Node starts with on a 64-bit machine. */
const MIN_HEAP_MB = 2048

/** The largest heap pawl gives ESLint, in MiB. A run that needs more should check fewer files at once. */
const MAX_HEAP_MB = 16_384

const MIB = 1024 * 1024

/** The option that sets the heap, as Node spells it with dashes or underscores. */
const HEAP_OPTION = /(?:^|\s)--max[-_]old[-_]space[-_]size(?:=|\s|$)/

/** The most of the memory ESLint may take for its heap, so the rest of the process still fits. */
const MAX_SHARE = 0.75

/** Reads the memory a process may use, in bytes. A test passes its own. */
export interface MemoryReader {
  /** The machine's memory. */
  total: () => number
  /** A container's limit, such as a cgroup's, or 0 when there is none. */
  constrained: () => number
}

const SYSTEM_MEMORY: MemoryReader = { total: totalmem, constrained: () => process.constrainedMemory() }

/**
 * The memory ESLint can use, in bytes: a container's limit when there is one below the machine's
 * memory, else the machine's memory. `os.totalmem()` reports the host's memory inside a container.
 */
export const availableMemory = (reader: MemoryReader = SYSTEM_MEMORY): number => {
  const total = reader.total()
  const constrained = reader.constrained()

  return constrained > 0 && constrained < total ? constrained : total
}

/**
 * The heap ESLint gets, in MiB: half the memory it can use, at least 2 GiB and at most 16 GiB, but
 * never more than three quarters of that memory. Type-aware rules keep a TypeScript program of the
 * whole project in memory, which on a large monorepo is more than Node's default heap holds.
 */
export const heapSize = (memory: number = availableMemory()): number => {
  const mib = memory / MIB

  return Math.min(MAX_HEAP_MB, Math.floor(mib * MAX_SHARE), Math.max(MIN_HEAP_MB, Math.floor(mib / 2)))
}

/** The heap Node gives a process by default here, in MiB, as V8 reports it. */
export const defaultHeap = (): number => Math.floor(getHeapStatistics().heap_size_limit / MIB)

/**
 * The NODE_OPTIONS ESLint runs with: the user's own, with a larger heap unless they already set
 * one, or the heap pawl would set is no larger than Node's default. Undefined leaves the
 * environment as it is.
 */
export const eslintNodeOptions = (
  current: string | undefined = process.env.NODE_OPTIONS,
  memory: number = availableMemory(),
  nodeDefault: number = defaultHeap()
): string | undefined => {
  if (current !== undefined && HEAP_OPTION.test(current)) return undefined

  const size = heapSize(memory)

  // On a small memory limit the share pawl allows can be below what Node takes by itself.
  if (size <= nodeDefault) return undefined

  return [current?.trim(), `--max-old-space-size=${size}`].filter(Boolean).join(' ')
}

/** The heap size set in NODE_OPTIONS, in MiB, if any. */
export const heapLimit = (options: string | undefined): number | undefined => {
  const match = /--max[-_]old[-_]space[-_]size[=\s]+(\d+)/.exec(options ?? '')

  return match?.[1] === undefined ? undefined : Number(match[1])
}

/** The most lines of an engine's error output a setup problem quotes. */
const MAX_LINES = 8

/** The most stack frames among them: the first few say where it broke, the rest are noise. */
const MAX_FRAMES = 3

/** The most characters of one quoted line, so a minified line cannot fill a terminal. */
const MAX_LINE = 400

/** A line of a JavaScript stack trace, or of the native one Node prints when it aborts. */
const isFrame = (line: string): boolean => /^\s*(?:at\s|\d+:\s)/.test(line)

/** The heading Node prints above the native stack trace when it aborts. */
const isTraceHeading = (line: string): boolean => /^-+ [\w ]*stack trace -+$/i.test(line.trim())

/** What a process printed besides stack traces: empty when it died without saying why. */
export const meaningful = (text: string | undefined): string =>
  (text ?? '')
    .split(/\r?\n/)
    .filter(line => line.trim().length > 0 && !isFrame(line) && !isTraceHeading(line))
    .join('\n')

/**
 * The first lines of an engine's error output that say what went wrong, without the rest of a
 * stack trace, and how many lines were left out. Blank lines do not count.
 */
export const excerpt = (text: string): string => {
  const lines = text
    .split(/\r?\n/)
    .map(line => line.trimEnd())
    .filter(line => line.trim().length > 0 && !isTraceHeading(line))
  const kept: string[] = []
  let frames = 0

  for (const line of lines) {
    if (kept.length >= MAX_LINES) break

    if (isFrame(line) && ++frames > MAX_FRAMES) continue

    kept.push(line.length > MAX_LINE ? `${line.slice(0, MAX_LINE)}...` : line)
  }

  const cut = lines.length - kept.length

  return cut > 0 ? `${kept.join('\n')}\n(${plural(cut, 'more line')} cut)` : kept.join('\n')
}

/** Node's words when the heap runs out, which it prints just before it aborts. */
const OUT_OF_MEMORY = /JavaScript heap out of memory|Reached heap limit|Ineffective mark-compacts near heap limit/

/**
 * True when the process died because its heap ran out. Node then aborts, so the process ends by
 * SIGABRT on Linux and macOS and with an exit code on Windows: what it printed is what tells.
 */
export const outOfMemory = (output: string | undefined): boolean => OUT_OF_MEMORY.test(output ?? '')

/**
 * What to say when ESLint ran out of memory, with the heap it had. `sure` is false when the system
 * stopped it without a word, as the Linux out-of-memory killer does.
 */
export const outOfMemoryMessage = (heap: number | undefined, sure = true): string =>
  [
    `ESLint ${sure ? 'ran' : 'may have run'} out of memory${heap === undefined ? '' : ` with a ${heap} MiB heap`}.`,
    'Type-aware rules hold a TypeScript program of the whole project in memory.',
    `Give it more with NODE_OPTIONS=--max-old-space-size=<MiB> (pawl uses half the memory it can use, up to ${MAX_HEAP_MB} MiB, unless NODE_OPTIONS sets it),`,
    'or check one part of the repo at a time, such as "pawl check packages/web".'
  ].join(' ')

/** The rule ESLint was running when it crashed, from the lines it adds to the error. */
const crashedRule = (text: string): string | undefined => /^Rule: "([^"]+)"/m.exec(text)?.[1]

/**
 * A hint for a crash that has a known cause: a rule that recursed until the stack overflowed.
 * Undefined when there is nothing to add.
 */
export const crashHint = (text: string): string | undefined => {
  if (!/Maximum call stack size exceeded/.test(text)) return undefined

  const rule = crashedRule(text)

  return rule
    ? `The rule ${rule} overflowed the stack. Turn it off in the policy's rules, or pin the plugin to a version without the problem.`
    : 'A rule overflowed the stack. The lines above name it; turn it off in the policy, or pin its plugin to a version without the problem.'
}
