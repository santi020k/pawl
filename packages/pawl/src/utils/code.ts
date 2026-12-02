/**
 * The code of a JavaScript or TypeScript file, for line scans that look for imports: comments,
 * regular expressions and the text of template literals blanked out, offsets and lines kept.
 */

/** The end of the code before a template literal that `import(` or `require(` takes as its specifier. */
const CALL_BEFORE = /\b(?:import|require)\s*\(\s*$/

/** How far back pawl looks for that call: far enough for the call and the space after it. */
const CALL_WINDOW = 32

/** The characters after which a `/` starts a regular expression rather than a division. */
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

/** The words before a quoted string that make it a module specifier: `from '...'`, `import '...'`, `require('...')`, `import('...')`. */
const SPECIFIER_BEFORE = /\b(?:from|import|require)\s*\(?\s*$/

/** The strings of an import attribute that set its resolution mode, which a scan of imports reads. */
const ATTRIBUTE_WORDS: ReadonlySet<string> = new Set(['resolution-mode', 'import', 'require'])

/** True when the quoted string from `start` to `end` is a module specifier or a resolution-mode word. */
const moduleString = (text: string, start: number, end: number): boolean =>
  SPECIFIER_BEFORE.test(text.slice(Math.max(0, start - CALL_WINDOW), start)) ||
  ATTRIBUTE_WORDS.has(text.slice(start + 1, end))

/** A run of text with every character but line ends turned into a space, so offsets and lines stay. */
const blank = (text: string): string => text.replace(/[^\n]/g, ' ')

/** An open `${}` of a template literal: how many braces of its own are open, and whether its template is kept. */
interface Interpolation {
  depth: number
  keep: boolean
}

/**
 * The code of a file with what cannot import anything blanked out: comments, the text of regular
 * expressions, and the literal text of template literals, except a template that `import(` or
 * `require(` takes as its specifier. The `${}` expressions of a template stay code, however deep
 * templates nest inside them: a stack keeps each open one and the braces open in it. A single
 * linear pass that reads quoted strings as they are, so a `//`, a brace or a quote in a string or
 * a comment is not mistaken for code. A string ends at its line's end, so a quote the pass
 * misreads costs one line at most. With `specifiersOnly`, as a scan of imports asks, the text of a
 * string blanks too, unless it is a module specifier or a `resolution-mode` word.
 */
export const codeOf = (text: string, { specifiersOnly = false }: { specifiersOnly?: boolean } = {}): string => {
  const parts: string[] = []
  let kept = 0
  let previous = ''
  const skip = (from: number, to: number): void => {
    if (to <= from) return

    parts.push(text.slice(kept, from), blank(text.slice(from, to)))
    kept = to
  }
  const open: Interpolation[] = []
  // Inside the literal text of a template, from `literal`, and whether that template is kept.
  let inTemplate = false
  let keep = false
  let literal = 0
  let index = 0

  while (index < text.length) {
    const char = text[index] ?? ''
    const next = text[index + 1]

    if (inTemplate) {
      if (char === '\\') {
        index += 2
      } else if (char === '`' || (char === '$' && next === '{')) {
        const interpolation = char === '$'
        const to = interpolation ? index + 2 : index

        if (!keep) skip(literal, to)
        if (interpolation) open.push({ depth: 0, keep })

        inTemplate = false
        index = to + (interpolation ? 0 : 1)
        previous = interpolation ? '{' : '`'
      } else {
        index++
      }
    } else if (char === '/' && next === '/') {
      const end = text.indexOf('\n', index)
      const to = end === -1 ? text.length : end

      skip(index, to)
      index = to
    } else if (char === '/' && next === '*') {
      const end = text.indexOf('*/', index + 2)
      const to = end === -1 ? text.length : end + 2

      skip(index, to)
      index = to
    } else if (char === '"' || char === "'") {
      let end = index + 1

      while (end < text.length && text[end] !== char && text[end] !== '\n') end += text[end] === '\\' ? 2 : 1

      // For a scan of imports, a string that names no module, as a fixture's source, is no code either.
      if (specifiersOnly && !moduleString(text, index, end)) skip(index + 1, Math.min(end, text.length))

      index = end + 1
      previous = char
    } else if (char === '`') {
      keep = CALL_BEFORE.test(text.slice(Math.max(0, index - CALL_WINDOW), index))
      inTemplate = true
      index++
      literal = index
    } else if (char === '}' && open.length > 0 && open.at(-1)?.depth === 0) {
      // The end of a `${}`: back to the literal text of its template.
      keep = open.pop()?.keep ?? false
      inTemplate = true
      index++
      literal = index - 1
    } else if (char === '/' && BEFORE_REGEX.has(previous)) {
      let end = index + 1
      let inClass = false

      while (end < text.length && text[end] !== '\n' && (inClass || text[end] !== '/')) {
        if (text[end] === '[') inClass = true
        else if (text[end] === ']') inClass = false

        end += text[end] === '\\' ? 2 : 1
      }

      // Without its closing slash on the line it is no regular expression pawl can read; the pass
      // goes on after what it read, so no character is read twice.
      if (text[end] === '/') skip(index + 1, end)

      index = end + 1
      previous = '/'
    } else {
      const top = open.at(-1)

      if (top && char === '{') top.depth++
      else if (top && char === '}') top.depth--

      if (!/\s/.test(char)) previous = char

      index++
    }
  }

  if (inTemplate && !keep) skip(literal, text.length)

  parts.push(text.slice(kept))

  return parts.join('')
}
