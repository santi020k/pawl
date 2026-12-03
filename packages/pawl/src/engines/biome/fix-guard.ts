import { readFileSync, statSync, writeFileSync } from 'node:fs'
import { extname, join } from 'node:path'
import type { Finding } from '../../types.ts'
import { EngineError } from '../engine.ts'
import { BIOME_EXTENSIONS } from './files.ts'
import { runBiome } from './run.ts'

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
    if (!BIOME_EXTENSIONS.has(extname(file).toLowerCase())) continue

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

/**
 * A changed file: its bytes before the fix and now, when the snapshot kept them, so it can be put
 * back or given what the fix wrote. Past the budget nothing can be put back, so only its name is
 * kept: reading its new bytes would hold every such file in memory for nothing.
 */
type Changed = { file: string; before: Buffer; after: Buffer } | { file: string; before: undefined }

const changedFile = (root: string, file: string, entry: SnapshotEntry): Changed | undefined => {
  const path = join(root, file)

  try {
    if ('bytes' in entry) {
      const after = readFileSync(path)

      return after.equals(entry.bytes) ? undefined : { file, before: entry.bytes, after }
    }

    const stat = statSync(path)

    return stat.size === entry.size && stat.mtimeMs === entry.mtimeMs ? undefined : { file, before: undefined }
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

/** A write the guard means to make: the bytes, and what the file holds if nobody else changed it. */
interface GuardWrite {
  file: string
  bytes: Buffer
  /** What pawl last saw in the file or wrote to it. */
  expected: Buffer
}

/** What came of a set of writes: the files that could not be written, with why, and the ones left alone. */
interface Written {
  failures: string[]
  /** Holding neither what pawl expected nor what it meant to write: something else changed them. */
  changed: string[]
}

/** The file's bytes now, or undefined when it cannot be read. */
const current = (root: string, file: string): Buffer | undefined => {
  try {
    return readFileSync(join(root, file))
  } catch {
    return undefined
  }
}

/**
 * Write each file, going on past one that fails, so no other file is left half put back. A file
 * that already holds the bytes is left as it is, and so is one that no longer holds what pawl
 * expects: an editor or another tool wrote it meanwhile, and pawl does not overwrite that. The
 * comparison and the write are two steps, so this narrows the window rather than closing it.
 */
const writeAll = (root: string, files: readonly GuardWrite[]): Written => {
  const written: Written = { failures: [], changed: [] }

  for (const { file, bytes, expected } of files) {
    const now = current(root, file)

    if (now?.equals(bytes)) continue

    if (!now?.equals(expected)) {
      written.changed.push(file)
      continue
    }

    try {
      writeFileSync(join(root, file), bytes)
    } catch (error) {
      written.failures.push(`${file} (${error instanceof Error ? error.message : String(error)})`)
    }
  }

  return written
}

/** The sentence that names the files pawl left alone because something else changed them, if any. */
const leftAlone = (changed: readonly string[]): string =>
  changed.length > 0
    ? ` ${changed.join(', ')} changed while pawl worked, so pawl left ${changed.length === 1 ? 'it' : 'them'} as ${changed.length === 1 ? 'it is' : 'they are'}; review with git diff.`
    : ''

/** The finding for a file pawl left alone because something else changed it while pawl guarded the fix. */
const changedFinding = (file: string, cause: string): Finding =>
  guardFinding(
    file,
    `A fix left this file unparsable${cause}, but the file changed again while pawl guarded the fix, so pawl left it as it is rather than overwrite that change. Review it with git diff -- ${JSON.stringify(file)}.`
  )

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
 * the fix left it. Each write first checks that the file still holds what pawl last saw or wrote;
 * a file something else changed meanwhile is left as it is and reported.
 */
export const guardFix = async (root: string, snapshot: FixSnapshot): Promise<FixGuardResult> => {
  const changed = [...snapshot].flatMap(([file, entry]) => changedFile(root, file, entry) ?? [])

  if (changed.length === 0) return { rolledBack: [], findings: [] }

  const broken = parseErrors((await runBiome({ root, files: changed.map(({ file }) => file) })).findings)
  const findings: Finding[] = []
  const suspects: { file: string; before: Buffer; after: Buffer }[] = []

  for (const entry of changed) {
    const { file } = entry

    if (!broken.has(file)) continue

    if (entry.before !== undefined) {
      suspects.push({ file, before: entry.before, after: entry.after })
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

  // Each file is put back only while it holds what the fix wrote, and given that back only while it
  // holds what pawl put back.
  const restore = writeAll(
    root,
    suspects.map(({ file, before, after }) => ({ file, bytes: before, expected: after }))
  )
  const owned = suspects.filter(({ file }) => !restore.changed.includes(file))
  const names = owned.map(({ file }) => file)
  const keepFix = (): Written =>
    writeAll(
      root,
      owned.map(({ file, before, after }) => ({ file, bytes: after, expected: before }))
    )

  if (restore.failures.length > 0) {
    // Some files could not be put back, so none is: every file keeps what the fix wrote.
    const kept = keepFix()

    throw new EngineError(
      `pawl could not put back ${restore.failures.join('; ')}, so ${names.join(', ')} keep what the fix wrote.${unwritten(kept.failures)}${leftAlone([...restore.changed, ...kept.changed])}`,
      { command: 'pawl fix' }
    )
  }

  for (const file of restore.changed) findings.push(changedFinding(file, cause(broken.get(file))))

  if (owned.length === 0) return { rolledBack: [], findings }

  let recheck: Awaited<ReturnType<typeof runBiome>>

  try {
    recheck = await runBiome({ root, files: names })
  } catch (error) {
    // Without the recheck pawl cannot tell which files the fix broke, so all keep what it wrote.
    const kept = keepFix()
    const reason = error instanceof Error ? error.message : String(error)

    throw new EngineError(
      `Biome could not recheck ${names.join(', ')}, which Biome flagged after the fix, so they keep what the fix wrote: ${reason}${unwritten(kept.failures)}${leftAlone([...restore.changed, ...kept.changed])}`,
      { command: error instanceof EngineError ? error.command : 'biome check', cause: error }
    )
  }

  const stillBroken = parseErrors(recheck.findings)
  const rolledBack: string[] = []
  // It did not parse before the fix either, so the fix broke nothing: keep what it wrote.
  const kept = writeAll(
    root,
    owned.flatMap(({ file, before, after }) =>
      stillBroken.has(file) ? [{ file, bytes: after, expected: before }] : []
    )
  )

  if (kept.failures.length > 0) {
    throw new EngineError(
      `pawl put back files a fix broke, but could not give the others back what the fix wrote: ${kept.failures.join('; ')}. Review them with git diff.${leftAlone(kept.changed)}`,
      { command: 'pawl fix' }
    )
  }

  for (const file of kept.changed) findings.push(changedFinding(file, cause(broken.get(file))))

  for (const { file } of owned) {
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
