import { readFileSync, statSync, writeFileSync } from 'node:fs'
import { extname, join } from 'node:path'
import type { Finding } from '../../types.ts'
import { EngineError } from '../engine.ts'
import { runBiome } from './run.ts'

/** The extensions of the files Biome parses, and so can tell broke under a fix. */
const PARSED = new Set([
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.ts',
  '.tsx',
  '.mts',
  '.cts',
  '.json',
  '.jsonc',
  '.css',
  '.graphql',
  '.gql',
  '.html',
  '.vue',
  '.svelte',
  '.astro'
])

/** Biome skips a file larger than this by default, so no fix of its can break one. */
const MAX_SIZE = 1024 * 1024

/** How many bytes of files the guard keeps before a fix, at most, so a large monorepo stays in memory. */
export const SNAPSHOT_BUDGET = 64 * 1024 * 1024

/**
 * The budget `snapshotFiles` uses when it is given none. Internal: tests make it small to reach
 * the files past it without writing 64 MiB. Not part of any public entry point.
 */
export const snapshotLimits = { budget: SNAPSHOT_BUDGET }

/** The rule of the finding for a file a fix broke, which pawl put back or could not. */
export const FIX_ROLLED_BACK = 'pawl/fix-rolled-back'

/**
 * One file as it was before a fix: its bytes, kept as they are so a file in any encoding comes
 * back unchanged, or past the budget only its size and time, which tell that it changed.
 */
export type SnapshotEntry = { bytes: Buffer } | { size: number; mtimeMs: number }

/** Each file a fix may change, from before the fix, by project path. */
export type FixSnapshot = ReadonlyMap<string, SnapshotEntry>

/**
 * Note the files a fix may change, so a file the fix leaves unparsable can be put back. Pass only
 * the files the engines are given. Their bytes are kept up to `budget`; past it, only their size
 * and time.
 */
export const snapshotFiles = (
  root: string,
  files: readonly string[],
  budget: number = snapshotLimits.budget
): FixSnapshot => {
  const snapshot = new Map<string, SnapshotEntry>()
  let kept = 0

  for (const file of files) {
    if (!PARSED.has(extname(file).toLowerCase())) continue

    try {
      const path = join(root, file)
      const stat = statSync(path)

      if (stat.size > MAX_SIZE) continue

      if (kept + stat.size <= budget) {
        const bytes = readFileSync(path)

        kept += bytes.length
        snapshot.set(file, { bytes })
      } else {
        snapshot.set(file, { size: stat.size, mtimeMs: stat.mtimeMs })
      }
    } catch {
      // Gone or unreadable: no fix can change it either.
    }
  }

  return snapshot
}

/** A changed file: its bytes before the fix when the snapshot kept them, and its bytes now. */
interface Changed {
  file: string
  before: Buffer | undefined
  after: Buffer
}

const changedFile = (root: string, file: string, entry: SnapshotEntry): Changed | undefined => {
  const path = join(root, file)

  try {
    if ('bytes' in entry) {
      const after = readFileSync(path)

      return after.equals(entry.bytes) ? undefined : { file, before: entry.bytes, after }
    }

    const stat = statSync(path)

    return stat.size === entry.size && stat.mtimeMs === entry.mtimeMs
      ? undefined
      : { file, before: undefined, after: readFileSync(path) }
  } catch {
    return undefined
  }
}

const parseErrors = (findings: readonly Finding[]): Map<string, Finding> => {
  const first = new Map<string, Finding>()

  for (const finding of findings) {
    if (finding.engineRule === 'parse' && !first.has(finding.file)) first.set(finding.file, finding)
  }

  return first
}

/** What the guard did after a fix. */
export interface FixGuardResult {
  /** The files put back as they were before the fix. Every finding the fix run made for them is stale. */
  rolledBack: string[]
  /**
   * For each file put back, what Biome finds in it now and one finding that says so. For a file
   * the fix broke that pawl kept no copy of, one finding that says how to put it back.
   */
  findings: Finding[]
}

const guardFinding = (file: string, message: string): Finding => ({
  file,
  line: 1,
  column: 1,
  engine: 'pawl',
  engineRule: FIX_ROLLED_BACK,
  rule: FIX_ROLLED_BACK,
  severity: 'error',
  message,
  fixable: false
})

/**
 * Write each file, going on past one that fails, so no other file is left half put back. Gives
 * back each file that could not be written, with why.
 */
const writeAll = (root: string, files: readonly { file: string; bytes: Buffer }[]): string[] =>
  files.flatMap(({ file, bytes }) => {
    try {
      writeFileSync(join(root, file), bytes)

      return []
    } catch (error) {
      return [`${file} (${error instanceof Error ? error.message : String(error)})`]
    }
  })

/** The sentence that names the files that could not be written back, if any. */
const unwritten = (failures: readonly string[]): string =>
  failures.length > 0
    ? ` These could not be written back either, so review them with git diff: ${failures.join('; ')}.`
    : ''

const cause = (finding: Finding | undefined): string => (finding ? ` (${finding.message} at line ${finding.line})` : '')

/**
 * After a fix, find the files it changed that no longer parse, and put each back as it was before
 * the fix when that text parsed. A file that did not parse before keeps what the fix wrote, and so
 * does one the snapshot kept no bytes of, which is reported with how to restore it. Runs Biome only
 * on the files the fix changed. An EngineError from Biome reaches the caller, with every file as
 * the fix left it.
 */
export const guardFix = async (root: string, snapshot: FixSnapshot): Promise<FixGuardResult> => {
  const changed = [...snapshot].flatMap(([file, entry]) => changedFile(root, file, entry) ?? [])

  if (changed.length === 0) return { rolledBack: [], findings: [] }

  const broken = parseErrors((await runBiome({ root, files: changed.map(({ file }) => file) })).findings)
  const findings: Finding[] = []
  const suspects: { file: string; before: Buffer; after: Buffer }[] = []

  for (const { file, before, after } of changed) {
    if (!broken.has(file)) continue

    if (before) {
      suspects.push({ file, before, after })
      continue
    }

    findings.push(
      guardFinding(
        file,
        `This file does not parse after the fix${cause(broken.get(file))}. Pawl kept no copy of it, past its memory budget, so it was not put back. Review the change with git diff -- ${JSON.stringify(file)} and fix it by hand. Restoring it from git, as with git restore, also discards your own uncommitted changes to it.`
      )
    )
  }

  if (suspects.length === 0) return { rolledBack: [], findings }

  const names = suspects.map(({ file }) => file)
  const keepFix = (): string[] =>
    writeAll(
      root,
      suspects.map(({ file, after }) => ({ file, bytes: after }))
    )
  const restoreFailures = writeAll(
    root,
    suspects.map(({ file, before }) => ({ file, bytes: before }))
  )

  if (restoreFailures.length > 0) {
    // Some files could not be put back, so none is: every file keeps what the fix wrote.
    throw new EngineError(
      `pawl could not put back ${restoreFailures.join('; ')}, so ${names.join(', ')} keep what the fix wrote.${unwritten(keepFix())}`,
      { command: 'pawl fix' }
    )
  }

  let recheck: Awaited<ReturnType<typeof runBiome>>

  try {
    recheck = await runBiome({ root, files: names })
  } catch (error) {
    // Without the recheck pawl cannot tell which files the fix broke, so all keep what it wrote.
    const failures = keepFix()
    const reason = error instanceof Error ? error.message : String(error)

    throw new EngineError(
      `Biome could not recheck ${names.join(', ')}, which Biome flagged after the fix, so they keep what the fix wrote: ${reason}${unwritten(failures)}`,
      { command: error instanceof EngineError ? error.command : 'biome check', cause: error }
    )
  }

  const stillBroken = parseErrors(recheck.findings)
  const rolledBack: string[] = []
  // It did not parse before the fix either, so the fix broke nothing: keep what it wrote.
  const keepFailures = writeAll(
    root,
    suspects.flatMap(({ file, after }) => (stillBroken.has(file) ? [{ file, bytes: after }] : []))
  )

  if (keepFailures.length > 0) {
    throw new EngineError(
      `pawl put back files a fix broke, but could not give the others back what the fix wrote: ${keepFailures.join('; ')}. Review them with git diff.`,
      { command: 'pawl fix' }
    )
  }

  for (const { file } of suspects) {
    if (stillBroken.has(file)) continue

    rolledBack.push(file)
    findings.push(
      ...recheck.findings.filter(finding => finding.file === file),
      guardFinding(
        file,
        `A fix left this file unparsable${cause(broken.get(file))}, so pawl put it back as it was. Only Biome's findings for it are listed; run "pawl check" again for the other engines'. Apply the remaining fixes by hand.`
      )
    )
  }

  return { rolledBack, findings }
}
