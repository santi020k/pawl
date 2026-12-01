import { readFileSync, statSync, writeFileSync } from 'node:fs'
import { extname, join } from 'node:path'
import type { Finding } from '../../types.ts'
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

/** The rule of the finding for a file a fix broke, which pawl put back. */
export const FIX_ROLLED_BACK = 'pawl/fix-rolled-back'

/** The text of each file a fix may change, from before the fix, by project path. */
export type FixSnapshot = ReadonlyMap<string, string>

/** Read the files a fix may change, so a file the fix leaves unparsable can be put back. */
export const snapshotFiles = (root: string, files: readonly string[]): FixSnapshot => {
  const snapshot = new Map<string, string>()

  for (const file of files) {
    if (!PARSED.has(extname(file).toLowerCase())) continue

    try {
      const path = join(root, file)

      if (statSync(path).size <= MAX_SIZE) snapshot.set(file, readFileSync(path, 'utf8'))
    } catch {
      // Gone or unreadable: no fix can change it either.
    }
  }

  return snapshot
}

const readOrUndefined = (path: string): string | undefined => {
  try {
    return readFileSync(path, 'utf8')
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
  /** The files put back as they were before the fix. */
  rolledBack: string[]
  /** For each file put back, what Biome finds in it now, and one finding that says it was put back. */
  findings: Finding[]
}

/**
 * After a fix, find the files it changed that no longer parse, and put each back as it was before
 * the fix when that text parsed. A file that did not parse before keeps what the fix wrote. Runs
 * Biome only on the files the fix changed. An EngineError from Biome reaches the caller.
 */
export const guardFix = async (root: string, snapshot: FixSnapshot): Promise<FixGuardResult> => {
  const changed = [...snapshot].flatMap(([file, before]) => {
    const after = readOrUndefined(join(root, file))

    return after !== undefined && after !== before ? [{ file, before, after }] : []
  })

  if (changed.length === 0) return { rolledBack: [], findings: [] }

  const broken = parseErrors((await runBiome({ root, files: changed.map(({ file }) => file) })).findings)
  const suspects = changed.filter(({ file }) => broken.has(file))

  if (suspects.length === 0) return { rolledBack: [], findings: [] }

  for (const { file, before } of suspects) writeFileSync(join(root, file), before)

  const recheck = await runBiome({ root, files: suspects.map(({ file }) => file) })
  const stillBroken = parseErrors(recheck.findings)
  const rolledBack: string[] = []
  const findings: Finding[] = []

  for (const { file, after } of suspects) {
    // It did not parse before the fix either, so the fix broke nothing: keep what it wrote.
    if (stillBroken.has(file)) {
      writeFileSync(join(root, file), after)
      continue
    }

    const cause = broken.get(file)
    const where = cause ? ` (${cause.message} at line ${cause.line})` : ''

    rolledBack.push(file)
    findings.push(...recheck.findings.filter(finding => finding.file === file), {
      file,
      line: 1,
      column: 1,
      engine: 'pawl',
      engineRule: FIX_ROLLED_BACK,
      rule: FIX_ROLLED_BACK,
      severity: 'error',
      message: `A fix left this file unparsable${where}, so pawl put it back as it was. Apply the remaining fixes by hand.`,
      fixable: false
    })
  }

  return { rolledBack, findings }
}
