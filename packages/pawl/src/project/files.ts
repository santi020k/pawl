/**
 * Which files a project has, and which ones changed. Git answers where there is a repository;
 * elsewhere a directory walk does.
 */

import { execFileSync } from 'node:child_process'
import { readdirSync, realpathSync } from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { Policy } from '../types.ts'
import { isFile, toPosix } from '../utils/fs.ts'
import { ALWAYS_IGNORED, allIgnores, skippedFolders, WALK_SKIP } from './ignores.ts'

const realpath = (path: string): string => {
  try {
    return realpathSync(path)
  } catch {
    return path
  }
}

/**
 * A path a caller names, as pawl keeps every path: relative to the root, with forward slashes and
 * no leading "./". The root itself is ".". Undefined for a path outside the root, which is not
 * part of the project. A path may be absolute, as hook runners such as lint-staged pass them.
 */
export const projectPath = (root: string, file: string): string | undefined => {
  const inside = (path: string): string | undefined =>
    path === '..' || path.startsWith(`..${sep}`) || isAbsolute(path) ? undefined : toPosix(path) || '.'
  const absolute = resolve(root, file)

  // A link in either path, such as /tmp on macOS, must not put a project file outside the project.
  return inside(relative(root, absolute)) ?? inside(relative(realpath(root), realpath(absolute)))
}

export const isGitRepo = (root: string): boolean => {
  try {
    execFileSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: root, stdio: 'pipe' })

    return true
  } catch {
    return false
  }
}

const gitOutput = (root: string, args: string[]): string =>
  execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    maxBuffer: 64 * 1024 * 1024
  })

const git = (root: string, args: string[]): string[] => gitOutput(root, args).split('\n').filter(Boolean)

/**
 * A git command that lists files. Read with `-z`, so each name comes as it is on disk: without it
 * git quotes and escapes any name with a character outside ASCII, and that file would never be found.
 */
const gitFiles = (root: string, [command, ...args]: [string, ...string[]]): string[] =>
  gitOutput(root, [command, '-z', ...args])
    .split('\0')
    .filter(Boolean)

/**
 * Files changed against HEAD, plus untracked ones. In a repository with no commit yet,
 * that is every file. Undefined outside a git repository, where nothing can say what changed:
 * the caller then looks at every file, because an empty list would pass a check without running it.
 *
 * While git runs the hooks of a commit, which it tells with `GIT_INDEX_FILE`, they are the files the
 * commit changes: an untracked file, or a change that is not staged, is not part of it, and must
 * not stop it.
 */
export const changedFiles = (
  root: string,
  env: Readonly<Record<string, string | undefined>> = process.env
): string[] | undefined => {
  let files: string[]

  try {
    files = env.GIT_INDEX_FILE
      ? gitFiles(root, ['diff', '--cached', '--name-only', '--diff-filter=d', '--relative'])
      : [
          ...gitFiles(root, ['diff', '--name-only', '--diff-filter=d', 'HEAD', '--relative']),
          ...gitFiles(root, ['ls-files', '--others', '--exclude-standard'])
        ]
  } catch {
    try {
      files = gitFiles(root, ['ls-files', '--cached', '--others', '--exclude-standard'])
    } catch {
      return undefined
    }
  }

  return [...new Set(files)].filter(file => isFile(join(root, file)))
}

/** Why `changedSince` could not tell which files changed. */
export class SinceError extends Error {
  readonly fix: string

  constructor(message: string, fix: string) {
    super(message)
    this.fix = fix
  }
}

/**
 * The commit the current branch left `ref` at: where `--since` compares from. Throws a
 * `SinceError` when git cannot answer.
 */
export const sinceBase = (root: string, ref: string): string => {
  if (!isGitRepo(root))
    throw new SinceError(`--since ${ref} needs a git repository.`, 'Run the check inside the repository.')

  let commit: string | undefined

  try {
    ;[commit] = git(root, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`])
  } catch {
    commit = undefined
  }

  if (!commit)
    throw new SinceError(
      `--since: git does not know "${ref}".`,
      'Fetch it first. In GitHub Actions, set "fetch-depth: 0" on actions/checkout.'
    )

  let base: string | undefined

  try {
    ;[base] = git(root, ['merge-base', commit, 'HEAD'])
  } catch {
    base = undefined
  }

  if (!base)
    throw new SinceError(
      `--since: "${ref}" and HEAD share no commit in this clone.`,
      'Fetch the full history. In GitHub Actions, set "fetch-depth: 0" on actions/checkout.'
    )

  return base
}

/**
 * Files changed since the current branch left `ref`: the commits on the branch,
 * what is not committed yet, and untracked files. Throws a `SinceError` when git
 * cannot answer, because an empty list would pass the check without running it.
 */
export const changedSince = (root: string, ref: string): string[] => {
  const base = sinceBase(root, ref)
  let files: string[] | undefined

  try {
    files = [
      ...gitFiles(root, ['diff', '--name-only', '--diff-filter=d', '--relative', base]),
      ...gitFiles(root, ['ls-files', '--others', '--exclude-standard'])
    ]
  } catch {
    files = undefined
  }

  if (!files)
    throw new SinceError(
      `--since: git could not list the files changed since "${ref}".`,
      'Run "git status" to see what is wrong with the repository.'
    )

  return [...new Set(files)].filter(file => isFile(join(root, file)))
}

/** A file of the project as it was at a commit, or undefined when it did not exist there. */
export const fileAt = (root: string, commit: string, file: string): string | undefined => {
  try {
    // "./" makes the path relative to the project folder, wherever the repository root is.
    return gitOutput(root, ['show', `${commit}:./${file}`])
  } catch {
    return undefined
  }
}

/** The values of one trailer on the commits from `base` to HEAD, such as "accept" for `Pawl-Baseline: accept`. */
export const trailersSince = (root: string, base: string, key: string): string[] => {
  try {
    return git(root, ['log', `--format=%(trailers:key=${key},valueonly,separator=%x0A)`, `${base}..HEAD`]).map(value =>
      value.trim()
    )
  } catch {
    return []
  }
}

/** What `listFiles` lists beyond what git tracks or would track. */
export interface ListOptions {
  /**
   * Also list the files git ignores, as engines do under `gitignore: false`. Pawl's own folders and
   * node_modules are never entered.
   */
  gitignored?: boolean
  /** A folder, as a project path, not to enter while listing ignored files: one the policy ignores. */
  skip?: (folder: string) => boolean
}

/**
 * How a check lists the project's files under its policy: under `gitignore: false` the engines check
 * what the .gitignore lists too, so the list takes it in, past the folders the policy ignores.
 */
export const policyListing = (
  root: string,
  policy: Pick<Policy, 'defaultIgnores' | 'gitignore' | 'ignore'>,
  detected: readonly string[] = []
): ListOptions =>
  policy.gitignore ? {} : { gitignored: true, skip: skippedFolders(allIgnores(root, policy, detected)) }

/** Every project file: what git tracks or would track, else a directory walk. */
export const listFiles = (root: string, { gitignored = false, skip }: ListOptions = {}): string[] => {
  let files: string[]

  try {
    files = gitFiles(root, ['ls-files', '--cached', '--others', '--exclude-standard']).filter(file =>
      isFile(join(root, file))
    )
  } catch {
    return walk(root, root)
  }

  if (!gitignored) return files

  // Git names an ignored folder once, with a trailing slash, rather than every file in it.
  const enter = (folder: string): boolean =>
    !folder.split('/').some(part => ALWAYS_IGNORED.includes(part)) && skip?.(folder) !== true
  const ignored = gitFiles(root, ['ls-files', '--others', '--ignored', '--exclude-standard', '--directory']).flatMap(
    entry => {
      if (!entry.endsWith('/')) return isFile(join(root, entry)) ? [entry] : []

      const folder = entry.slice(0, -1)

      return enter(folder) ? walk(root, join(root, folder), name => !enter(name)) : []
    }
  )

  return [...new Set([...files, ...ignored])]
}

const walk = (
  root: string,
  dir: string,
  skipFolder: (path: string) => boolean = path => WALK_SKIP.has(path.slice(path.lastIndexOf('/') + 1))
): string[] => {
  const files: string[] = []

  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = toPosix(relative(root, join(dir, entry.name)))

    if (entry.isDirectory()) {
      if (!skipFolder(path)) files.push(...walk(root, join(dir, entry.name), skipFolder))
    } else if (entry.isFile()) {
      files.push(path)
    }
  }

  return files
}
