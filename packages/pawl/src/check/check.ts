import { join } from 'node:path'
import { type FixGuardResult, type FixSnapshot, guardFix, snapshotFiles } from '../engines/biome/fix-guard.ts'
import { biomeInstalled } from '../engines/biome/run.ts'
import { type Engine, EngineError, type RunOptions } from '../engines/engine.ts'
import { formatterOwnership } from '../engines/eslint/format-ownership.ts'
import { checkLanguages } from '../engines/languages/check.ts'
import { activeEngines } from '../engines/registry.ts'
import { lockIssues } from '../policy/merge.ts'
import { loadProject } from '../policy/project.ts'
import {
  changedFiles,
  changedSince,
  fileAt,
  listFiles,
  policyListing,
  projectPath,
  SinceError,
  sinceBase,
  trailersSince
} from '../project/files.ts'
import { configIgnores, ignoreMatcher } from '../project/ignores.ts'
import { idlePacksIssue } from '../project/toolset.ts'
import { narrowWorkspaceTypes } from '../project/unbuilt.ts'
import { runScans, scansReadIgnored } from '../scans/registry.ts'
import { levelForFile, scanIgnores } from '../scans/scan.ts'
import type { Finding, Policy, SetupIssue } from '../types.ts'
import { isDirectory } from '../utils/fs.ts'
import { mapAsync } from '../utils/list.ts'
import { olderThan } from '../utils/semver.ts'
import {
  applyBaseline,
  BASELINE_FILE,
  type Baseline,
  createBaseline,
  isParseError,
  newSuppressions,
  parseBaseline,
  readBaseline,
  type Suppression,
  scanSuppressions,
  unreadableBaseline,
  writeBaseline
} from './baseline.ts'
import { ACCEPT_TRAILER, accepts, BASELINE_GROWTH, baselineGrowth, growthFinding } from './baseline-growth.ts'
import { engineTitle } from './output.ts'
import { type CheckResult, isBlocked } from './result.ts'
import { scanTests, type TestFile, testCounts, weakerTests } from './tests.ts'

export interface CheckOptions {
  root: string
  /** Opt in to the declared deterministic ESLint cache. Fix runs are always uncached. */
  eslintCache?: boolean
  /**
   * Check files changed against HEAD and untracked files. When `GIT_INDEX_FILE` is set, as in a
   * commit hook, select only staged paths, excluding untracked files and files with only unstaged
   * changes. Outside a git repository, check every file. Ignored when `since` or `files` is given.
   */
  changed?: boolean
  /**
   * Check files changed since the branch left this git ref, such as `origin/main`, and check for
   * baseline growth. This takes precedence over `changed`. The CLI refuses `--since` with `--changed`.
   */
  since?: string
  /**
   * Check these files and folders, including unchanged files, even when `changed` or `since` is
   * given. The baseline-growth check for `since` still applies. Paths are relative to the root or
   * absolute and inside it. A folder stands for every file in it.
   */
  files?: readonly string[]
  /** Apply safe fixes and formatting before reporting. */
  fix?: boolean
  /**
   * Record everything found as the new baseline and report nothing but the parse errors, which the
   * baseline never takes: a file that does not parse was not checked.
   */
  updateBaseline?: boolean
  /** Reuse a policy that is already loaded. */
  policy?: Policy
  /** Fail when there are more new warnings than this. The policy's `maxWarnings`, when lower, wins. */
  maxWarnings?: number
  /** Told when each engine starts and ends, for a person watching. */
  progress?: (event: CheckProgress) => void
  /**
   * `root` looks only at the files outside every workspace package, such as the repository's own
   * scripts and config, which can be checked before any package is built. It narrows `changed`,
   * `since` and `files` too. `all`, the default, looks at every file.
   */
  scope?: 'all' | 'root'
}

/** An engine of a check that started, or ended. */
export interface CheckProgress {
  engine: string
  done: boolean
}

/** The lower of two warning limits, so a command line cannot loosen what the policy sets. */
const lowerLimit = (...limits: (number | undefined)[]): number | undefined => {
  const given = limits.filter((limit): limit is number => limit !== undefined)

  return given.length > 0 ? Math.min(...given) : undefined
}

const byPosition = (a: Finding, b: Finding): number =>
  a.file.localeCompare(b.file) || a.line - b.line || a.column - b.column || a.rule.localeCompare(b.rule)

/** What one engine added to a check. */
interface EngineOutcome {
  findings: Finding[]
  setup: SetupIssue[]
  commands: string[]
  /** The engine was started. With a fix it may have written files, even when it then failed. */
  started?: boolean
}

/**
 * The setup problem for an engine older than this pawl works with, or undefined. Such an engine
 * stops on the config pawl gives it, with pages of errors about rules and options it does not know,
 * so it does not run, and one line says what to do. A newer one runs; the doctor reports it.
 */
const outdated = (engine: Engine, root: string): SetupIssue | undefined => {
  const installed = engine.version(root)

  if (engine.range === undefined || installed === undefined || !olderThan(installed, engine.range)) return undefined

  return {
    code: 'engine-failed',
    message: `${engineTitle(engine.name)} did not run: ${engine.packageName} ${installed} is installed, older than the versions this pawl works with (${engine.range}).`,
    fix: 'Run "pawl upgrade" to install a version pawl works with.'
  }
}

/** What pawl reads in the files itself: the findings of its own scans, the comments that switch checks off, and the tests. */
interface OwnReading {
  findings: Finding[]
  suppressions: Suppression[]
  tests: TestFile[]
}

/**
 * Do pawl's own work while the engines run. When the work throws, the error waits for the engines
 * to end, so none of them is left running with no one to hear how it ended.
 */
const whileRunning = async <T>(running: Promise<unknown>, work: () => T): Promise<T> => {
  try {
    return work()
  } catch (error) {
    await running.catch(() => undefined)

    throw error
  }
}

/** Run one engine. An engine that cannot run is a setup problem, so the other engines still report. */
const runEngine = async (engine: Engine, options: RunOptions): Promise<EngineOutcome> => {
  try {
    const { findings, command } = await engine.run(options)

    return { findings, setup: [], commands: [command], started: true }
  } catch (error) {
    if (!(error instanceof EngineError)) throw error

    const failed: SetupIssue = { code: 'engine-failed', message: `${engine.name} could not run: ${error.message}` }

    // The runs that ended before the failure are kept: they ran, and a fix wrote their files.
    return { findings: [], setup: [failed], commands: [...error.ran], started: true }
  }
}

/**
 * Put back each file a fix left unparsable. Biome could not check the fixed files is a setup
 * problem: the fix cannot be trusted then.
 */
const guardFixedFiles = async (
  root: string,
  snapshot: FixSnapshot
): Promise<FixGuardResult & { issue?: SetupIssue }> => {
  try {
    return await guardFix(root, snapshot)
  } catch (error) {
    if (!(error instanceof EngineError)) throw error

    return {
      rolledBack: [],
      findings: [],
      issue: {
        code: 'engine-failed',
        message: `pawl could not check that the fixed files still parse: ${error.message}`,
        fix: 'Review the changes the fix made, for example with "git diff".'
      }
    }
  }
}

/** The part of a project a run looks at. */
interface Scope {
  /** What the engines are given: files, and folders as the caller named them. */
  targets: string[]
  /** Every file in scope, one by one, for pawl's own checks. */
  files: string[]
}

/** The files `--since` or `--changed` asks for. Undefined means every file. */
const gitScope = (root: string, options: CheckOptions, setup: SetupIssue[]): Scope | undefined => {
  const whole = (files: string[]): Scope => ({ targets: files, files })

  if (options.since === undefined) {
    const changed = options.changed ? changedFiles(root) : undefined

    return changed && whole(changed)
  }

  try {
    return whole(changedSince(root, options.since))
  } catch (error) {
    if (!(error instanceof SinceError)) throw error

    // Nothing runs: checking every file, or none, would answer a question nobody asked.
    setup.push({ code: 'since-unresolved', message: error.message, fix: error.fix })

    return whole([])
  }
}

/**
 * The files and folders a caller named, as project paths. The engines walk a folder themselves;
 * pawl's own checks need its files listed. Naming the root is the same as naming nothing.
 */
const namedScope = (root: string, named: readonly string[], repoFiles: () => string[]): Scope | undefined => {
  const targets = [...new Set(named.flatMap(file => projectPath(root, file) ?? []))]

  if (targets.includes('.')) return undefined

  const folders = targets.filter(target => isDirectory(join(root, target)))

  if (folders.length === 0) return { targets, files: targets }

  const inFolders = repoFiles().filter(file => folders.some(folder => file.startsWith(`${folder}/`)))

  return { targets, files: [...new Set([...targets.filter(target => !folders.includes(target)), ...inFolders])] }
}

/** True for a file inside one of the workspace's package folders. */
const inPackage = (packages: readonly string[]): ((file: string) => boolean) => {
  const folders = packages.map(dir => `${dir}/`)

  return file => folders.some(folder => file.startsWith(folder))
}

/**
 * The part of a scope outside every workspace package: each file by name, since a folder the
 * engines walk could hold a package. Every file of the repository when nothing narrowed it yet.
 */
const rootScope = (
  scope: Scope | undefined,
  repoFiles: () => string[],
  packages: readonly string[]
): Scope | undefined => {
  // Without workspace packages every file is a root file: the engines walk the repo themselves,
  // rather than take every file by name in chunks.
  if (packages.length === 0) return scope

  const inside = inPackage(packages)
  const files = (scope?.files ?? repoFiles()).filter(file => !inside(file))

  return { targets: files, files }
}

/**
 * The baseline compared with the one where the branch left `ref`: a finding when it allows more,
 * unless a commit on the branch accepts it with a `Pawl-Baseline: accept` trailer.
 */
const growthSince = (root: string, ref: string, baseline: Baseline | undefined, policy: Policy): Finding[] => {
  const severity = levelForFile(policy, BASELINE_GROWTH, BASELINE_FILE, 'error')

  if (severity === 'off') return []

  let base: string

  try {
    base = sinceBase(root, ref)
  } catch {
    // The scope already reported why git could not answer.
    return []
  }

  if (trailersSince(root, base, ACCEPT_TRAILER).some(accepts)) return []

  const text = fileAt(root, base, BASELINE_FILE)
  let before: Baseline | undefined

  try {
    before = text === undefined ? undefined : parseBaseline(JSON.parse(text))
  } catch {
    before = undefined
  }

  const lines = baselineGrowth(before, baseline)

  return lines.length === 0 ? [] : [growthFinding(ref, lines, severity)]
}

/** Run every active engine, then pawl's own checks, and compare with the baseline. */
export const check = async (options: CheckOptions): Promise<CheckResult> => {
  const project = await loadProject(options.root, options.policy)
  const { root, policy, detection } = project
  const setup: SetupIssue[] = []
  const commands: string[] = []
  const engines: CheckResult['engines'] = []
  const ignored = ignoreMatcher(root, policy, detection.ignores)
  // Pawl's own scans also read agent rules files in the folders the default ignores skip.
  const ownIgnored = scanIgnores(root, policy, detection.ignores, scansReadIgnored)
  let cachedFiles: string[] | undefined
  // Under `gitignore: false` the engines check what git ignores too, so pawl lists it, past its own ignores.
  const repoFiles = (): string[] => (cachedFiles ??= listFiles(root, policyListing(root, policy, detection.ignores)))
  const named = options.files ? namedScope(root, options.files, repoFiles) : gitScope(root, options, setup)
  const asked = options.scope === 'root' ? rootScope(named, repoFiles, detection.workspace.packages) : named
  const scoped = asked && {
    targets: asked.targets.filter(file => !ignored(file)),
    files: asked.files.filter(file => !ownIgnored(file))
  }
  // Nothing for the engines: they do not run, though pawl's own scans may still have files.
  const noTargets = scoped !== undefined && scoped.targets.length === 0
  const empty = noTargets && scoped.files.length === 0
  // Without its baseline a check would report every old finding as new, so it does not run at all.
  const unreadable = options.updateBaseline === true ? undefined : unreadableBaseline(root)
  let idle = empty || unreadable !== undefined

  if (unreadable) setup.push(unreadable)

  setup.push(...lockIssues(policy))

  const packsIssue = idlePacksIssue(policy, project.tools)

  if (packsIssue) setup.push(packsIssue)

  // A scoped check, such as --scope root, --changed, --since, named files or a hook, can run before
  // the build. Unbuilt packages only block a type-aware engine there when a file it checks reaches
  // one of them; otherwise its rules never read their missing types. A whole-repo check still blocks.
  // Each file, not the folders a caller named, so a named folder is read file by file.
  if (scoped !== undefined && detection.workspace.packages.length > 0)
    narrowWorkspaceTypes(root, detection.workspace, scoped.files)

  const active = activeEngines(project.tools)
  // An engine that is too old cannot read the config pawl gives it, so nothing asks it anything.
  const tooOld = new Map(
    active.map(engine => [engine.name, engine.installed(root) ? outdated(engine, root) : undefined])
  )

  if (!idle && project.tools.biome && project.tools.eslint && !tooOld.get('eslint')) {
    const ownership = await formatterOwnership(
      project,
      (scoped?.files ?? repoFiles()).filter(file => !ignored(file))
    )
    setup.push(...ownership)
    if (ownership.length > 0) idle = true
  }

  const findings: Finding[] = []
  const own = scoped ? { files: scoped.files } : { projectFiles: repoFiles() }
  const run: RunOptions = {
    root,
    eslintCache: options.eslintCache === true,
    ...(scoped ? { files: scoped.targets } : {}),
    write: options.fix === true,
    // For Prettier, which has no config file of pawl's to read them from.
    ignore: configIgnores(policy, detection.ignores),
    gitignore: policy.gitignore
  }

  engines.push(...active.flatMap(engine => (engine.name === 'prettier' ? [] : [engine.name])))

  // A fix that breaks a file must not stay on disk: the text before it is kept to put back.
  const guarded =
    run.write === true && !idle && !noTargets && project.tools.biome && biomeInstalled(root)
      ? snapshotFiles(
          root,
          (scoped?.files ?? repoFiles()).filter(file => !ignored(file))
        )
      : undefined

  // Pawl's own reading of the files, which needs nothing the engines report.
  const ownFindings = (): Finding[] => runScans({ root, policy, ignores: detection.ignores, ...own })
  const ownMarks = (): Omit<OwnReading, 'findings'> => {
    const files = scoped ? scoped.files : repoFiles()

    return { suppressions: scanSuppressions(root, ignored, files), tests: scanTests(root, ignored, files) }
  }

  // A check only reads, so its engines run at the same time. A fix writes files that the next
  // engine reads, so there each engine waits for the one before it. Either way the outcomes are
  // taken in the order of the registry, so the report does not depend on which engine ends first.
  const running = mapAsync(
    active,
    async (engine): Promise<EngineOutcome> => {
      const installed = engine.installed(root)
      const old = installed ? tooOld.get(engine.name) : undefined
      // Whether it runs is known before the inspection, which can then skip what only a run needs.
      const state = engine.inspect(project, { runs: installed && !old && !idle && !noTargets })

      if (!installed) return { findings: [], setup: [...state.issues, engine.missing], commands: [] }

      if (old) return { findings: [], setup: [...state.issues, old], commands: [] }

      if (idle || noTargets || !state.runnable) return { findings: [], setup: state.issues, commands: [] }

      options.progress?.({ engine: engine.name, done: false })

      const outcome = await runEngine(engine, run)

      options.progress?.({ engine: engine.name, done: true })

      return { ...outcome, setup: [...state.issues, ...outcome.setup] }
    },
    { together: !run.write }
  )
  // A check reads the files itself while the engines run, since nothing writes them. A fix waits:
  // pawl reads what the engines, and then the tools of other languages, wrote.
  const early: OwnReading | undefined =
    run.write || idle ? undefined : await whileRunning(running, () => ({ findings: ownFindings(), ...ownMarks() }))
  const outcomes = await running

  for (const outcome of outcomes) {
    findings.push(...outcome.findings)
    setup.push(...outcome.setup)
    commands.push(...outcome.commands)
  }

  // Once an engine was started on a fix, whether or not it finished: one that failed may have written
  // files first. The guard reads before it writes, and its own failure is a setup problem next to
  // the engine's, which stays.
  if (guarded && guarded.size > 0 && outcomes.some(outcome => outcome.started === true)) {
    const guard = await guardFixedFiles(root, guarded)

    if (guard.issue) setup.push(guard.issue)

    // The findings of a file put back are of the broken text, so only those go. The guard's own
    // findings always stay: one for a file it could not put back is the only sign the file broke.
    const restored = new Set(guard.rolledBack)
    const unbroken = findings.filter(finding => !restored.has(finding.file))

    findings.length = 0
    findings.push(...unbroken, ...guard.findings)
  }

  // Pawl's own checks for the files no engine reads.
  if (!idle) {
    findings.push(...(early?.findings ?? ownFindings()))

    // The other languages the policy names, each with its own tools.
    // The tools of other languages get only the files past every ignore.
    const languageFiles = scoped
      ? { files: scoped.files.filter(file => !ignored(file)) }
      : { projectFiles: repoFiles() }
    const languages = await checkLanguages({
      root,
      policy,
      detection,
      ignored,
      write: options.fix === true,
      ...languageFiles
    })

    engines.push(...languages.engines)
    commands.push(...languages.commands)
    setup.push(...languages.setup)
    findings.push(...languages.findings)
  }

  const maxWarnings = lowerLimit(options.maxWarnings, policy.maxWarnings)
  const limit = maxWarnings === undefined ? {} : { maxWarnings }

  // The policy's ignore list applies at once, even before the engine config is synced. Pawl's own
  // findings follow the ignores of its scans, which read agent rules files the engines skip.
  const kept = findings.filter(finding => !(finding.engine === 'pawl' ? ownIgnored : ignored)(finding.file))
  const { suppressions, tests } = idle ? { suppressions: [], tests: [] } : (early ?? ownMarks())

  if (options.updateBaseline) {
    // A check that did not complete knows only some of the findings. Recorded as the baseline,
    // they would make every finding it missed fail later as new, so the file is left as it is.
    const complete = !isBlocked(setup)
    // A file an engine could not parse was not checked, so its parse errors stay new and are reported.
    const unparsed = complete ? kept.filter(isParseError).sort(byPosition) : []

    if (complete) writeBaseline(root, createBaseline(kept, suppressions, testCounts(tests)))

    return {
      findings: unparsed,
      baselined: complete ? kept.length - unparsed.length : 0,
      setup,
      engines,
      commands,
      hasBaseline: complete || readBaseline(root) !== undefined,
      canShrinkBaseline: false,
      nothingToCheck: empty,
      ...limit
    }
  }

  const baseline = readBaseline(root)
  const { fresh, baselined, canShrink } = applyBaseline(kept, baseline)
  const whole = scoped === undefined && !isBlocked(setup)
  const ratchet = weakerTests(tests, baseline?.tests, { policy, whole, ignored })
  const uncounted = baseline !== undefined && baseline.tests === undefined && testCounts(tests)

  // A new skipped test the ratchet fails is the one the engine's own skipped-test rule warns about.
  const skips = new Set(ratchet.findings.map(finding => `${finding.file}:${finding.line}`))
  const engineFresh = fresh.filter(
    finding => !(finding.rule === 'vitest/no-disabled-tests' && skips.has(`${finding.file}:${finding.line}`))
  )

  const growth =
    options.since === undefined || isBlocked(setup) ? [] : growthSince(root, options.since, baseline, policy)

  return {
    findings: [...engineFresh, ...newSuppressions(suppressions, baseline), ...ratchet.findings, ...growth].sort(
      byPosition
    ),
    baselined,
    setup,
    engines,
    commands,
    hasBaseline: baseline !== undefined,
    // A partial run cannot tell whether findings elsewhere are gone, nor can a run where an engine failed.
    canShrinkBaseline: whole && (canShrink || ratchet.canTighten),
    ...(uncounted && Object.keys(uncounted).length > 0 ? { testsUncounted: true } : {}),
    nothingToCheck: empty,
    ...limit
  }
}
