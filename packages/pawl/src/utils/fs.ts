import { lstatSync, mkdirSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

/** The directories from `start` up to the filesystem root, nearest first. */
export const ancestors = (start: string): string[] => {
  const dirs = [resolve(start)]

  while (dirname(dirs.at(-1) as string) !== dirs.at(-1)) dirs.push(dirname(dirs.at(-1) as string))

  return dirs
}

/** A path with forward slashes, as pawl keeps every path. */
export const toPosix = (path: string): string => (sep === '/' ? path : path.split(sep).join('/'))

/**
 * A Windows path without the verbatim prefix some tools print, as rustfmt prints
 * `\\?\C:\repo\src\lib.rs`: `C:\repo\src\lib.rs`, and `\\?\UNC\server\share` as
 * `\\server\share`. Any other path is returned as it is.
 */
export const withoutVerbatimPrefix = (path: string): string => {
  if (path.startsWith('\\\\?\\UNC\\')) return `\\\\${path.slice('\\\\?\\UNC\\'.length)}`

  return path.startsWith('\\\\?\\') ? path.slice('\\\\?\\'.length) : path
}

/** True when the path exists and is a regular file. */
export const isFile = (path: string): boolean => {
  try {
    return statSync(path).isFile()
  } catch {
    return false
  }
}

/** True when the path exists and is a folder. */
export const isDirectory = (path: string): boolean => {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

/** Write a file, creating its folder first. */
export const writeText = (file: string, text: string): void => {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, text)
}

/**
 * True when the project's `.pawl` folder cannot safely hold pawl's records: it is a link, not a
 * folder, or its real path is not inside the project. A missing folder is safe: pawl creates it.
 */
export const unsafePawlDirectory = (root: string): boolean => {
  const path = join(root, '.pawl')
  const stat = lstatSync(path, { throwIfNoEntry: false })

  if (!stat) return false
  if (stat.isSymbolicLink() || !stat.isDirectory()) return true

  const inside = relative(realpathSync(root), realpathSync(path))

  return inside === '' || inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside)
}
