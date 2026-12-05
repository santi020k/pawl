/**
 * Biome ends an Astro file's frontmatter at the first line that is `---`, even inside a template
 * literal, a string or a comment, so the script it reads stops early and does not parse. Astro's
 * own compiler reads such a file. This finds that line with one pass over the text.
 */

/** Where Biome ends the frontmatter early, and what that line sits inside. */
export interface EarlyFrontmatterEnd {
  /** The line, from 1, that Biome takes for the end of the frontmatter. */
  line: number
  inside: 'template literal' | 'string' | 'comment'
}

/** Why an Astro file does not parse for Biome, and what to do, for a check's finding and the doctor. */
export const EARLY_FRONTMATTER_ADVICE =
  'Biome ends Astro frontmatter at the first line that is "---", even inside a template literal. Move the text with that line into a .ts module and import it.'

/** A line Biome reads as the frontmatter fence: `---`, then only spaces or tabs. */
const isFence = (text: string, start: number, end: number): boolean => {
  if (!text.startsWith('---', start)) return false

  for (let index = start + 3; index < end; index++) {
    const character = text[index]

    if (character !== ' ' && character !== '\t' && character !== '\r') return false
  }

  return true
}

/** Characters after which a `/` starts a regular expression rather than dividing. */
const BEFORE_REGEX = new Set([
  '',
  '(',
  ',',
  '=',
  ':',
  '[',
  '!',
  '&',
  '|',
  '?',
  '{',
  '}',
  ';',
  '+',
  '-',
  '*',
  '%',
  '<',
  '>',
  '~',
  '^'
])

type Mode = 'code' | 'line-comment' | 'block-comment' | 'single' | 'double' | 'template' | 'regex'

const insideOf = (mode: Mode, expressions: number): EarlyFrontmatterEnd['inside'] | undefined => {
  if (mode === 'template' || expressions > 0) return 'template literal'

  if (mode === 'single' || mode === 'double') return 'string'

  if (mode === 'block-comment') return 'comment'

  return undefined
}

/**
 * The line where Biome would end an Astro file's frontmatter early, or undefined when the file has
 * no frontmatter or Biome reads it whole. A linear scan: no regular expression, no backtracking.
 */
export const earlyFrontmatterEnd = (text: string): EarlyFrontmatterEnd | undefined => {
  let index = 0
  let line = 1

  // The frontmatter opens on the first line that is not blank.
  for (;;) {
    if (index >= text.length) return undefined

    const newline = text.indexOf('\n', index)
    const end = newline === -1 ? text.length : newline

    if (text.slice(index, end).trim() !== '') {
      if (!isFence(text, index, end)) return undefined

      index = end + 1
      line++
      break
    }

    index = end + 1
    line++
  }

  let mode: Mode = 'code'
  // The brace depth of each `${` the scan is inside, innermost last.
  const expressions: number[] = []
  let previous = ''
  let lineStart = true
  let inClass = false

  for (; index < text.length; index++) {
    if (lineStart) {
      lineStart = false

      const newline = text.indexOf('\n', index)

      if (isFence(text, index, newline === -1 ? text.length : newline)) {
        const inside = insideOf(mode, expressions.length)

        return inside ? { line, inside } : undefined
      }
    }

    const character = text[index] ?? ''

    if (character === '\n') {
      line++
      lineStart = true

      // A line comment, a regular expression and a plain string end with the line.
      if (mode === 'line-comment' || mode === 'regex') mode = 'code'

      if ((mode === 'single' || mode === 'double') && text[index - 1] !== '\\') mode = 'code'

      continue
    }

    switch (mode) {
      case 'line-comment':
        break
      case 'block-comment':
        if (character === '*' && text[index + 1] === '/') {
          mode = 'code'
          index++
        }

        break
      case 'single':
      case 'double':
        if (character === '\\') index += text[index + 1] === '\n' ? 0 : 1
        else if (character === (mode === 'single' ? "'" : '"')) {
          mode = 'code'
          previous = 'a'
        }

        break
      case 'regex':
        if (character === '\\') index++
        else if (character === '[') inClass = true
        else if (character === ']') inClass = false
        else if (character === '/' && !inClass) {
          mode = 'code'
          previous = 'a'
        }

        break
      case 'template':
        if (character === '\\') index += text[index + 1] === '\n' ? 0 : 1
        else if (character === '`') {
          mode = 'code'
          previous = 'a'
        } else if (character === '$' && text[index + 1] === '{') {
          expressions.push(0)
          mode = 'code'
          previous = '{'
          index++
        }

        break
      case 'code': {
        const next = text[index + 1]

        if (character === '/' && next === '/') mode = 'line-comment'
        else if (character === '/' && next === '*') {
          mode = 'block-comment'
          index++
        } else if (character === '/' && BEFORE_REGEX.has(previous)) {
          mode = 'regex'
          inClass = false
        } else if (character === "'") mode = 'single'
        else if (character === '"') mode = 'double'
        else if (character === '`') mode = 'template'
        else if (character === '{' && expressions.length > 0) {
          expressions[expressions.length - 1] = (expressions.at(-1) ?? 0) + 1
        } else if (character === '}' && expressions.length > 0) {
          const depth = expressions.at(-1) ?? 0

          if (depth === 0) {
            expressions.pop()
            mode = 'template'
          } else expressions[expressions.length - 1] = depth - 1
        }

        if (mode === 'code' && character !== ' ' && character !== '\t' && character !== '\r') previous = character

        break
      }
    }
  }

  return undefined
}
