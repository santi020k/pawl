/**
 * The code of a JavaScript or TypeScript file, for line scans that look for imports: comments,
 * regular expressions and the text of template literals blanked out, offsets and lines kept.
 */

/** The keywords after which a `/` starts a regular expression: each begins or continues an expression. */
const REGEX_KEYWORDS: ReadonlySet<string> = new Set([
  'return',
  'throw',
  'typeof',
  'instanceof',
  'in',
  'of',
  'new',
  'delete',
  'void',
  'yield',
  'await',
  'case',
  'do',
  'else'
])

/** The tokens after which a `/` divides: the end of a value, as `)`, `]`, a name, a number or a string. */
const VALUE_END: ReadonlySet<string> = new Set([')', ']', '"', "'", '`'])

/** The strings of an import attribute that set its resolution mode, which a scan of imports reads. */
const ATTRIBUTE_WORDS: ReadonlySet<string> = new Set(['resolution-mode', 'import', 'require'])

/** A character of an identifier or keyword. */
const WORD = /[\w$]/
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
 * string blanks too, unless it is a module specifier or a `resolution-mode` word. Whether a string
 * or template names a module is decided by the tokens before it, past whitespace and comments:
 * `from`, `import`, or `import(` and `require(`, so a comment in between changes nothing.
 */
export const codeOf = (text: string, { specifiersOnly = false }: { specifiersOnly?: boolean } = {}): string => {
  const parts: string[] = []
  let kept = 0
  // The last two tokens of code, past whitespace and comments: a keyword, a word or one punctuation
  // character. What a string or template follows decides whether it names a module.
  let last = ''
  let beforeLast = ''
  const token = (value: string): void => {
    beforeLast = last
    last = value
  }
  // A `/` starts a regular expression at the start, after a keyword that begins an expression, and
  // after punctuation that is not the end of a value. After a name, a number or `)` it divides.
  const regexAllowed = (): boolean =>
    last === '' || REGEX_KEYWORDS.has(last) || (!VALUE_END.has(last) && !WORD.test(last.at(-1) ?? ''))
  // Right after `import(` or `require(`, as a module specifier is.
  const inCall = (): boolean => last === '(' && (beforeLast === 'import' || beforeLast === 'require')
  // Right after `from`, `import` or one of those calls.
  const afterSpecifierWord = (): boolean => last === 'from' || last === 'import' || inCall()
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
        token(interpolation ? '{' : '`')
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
      const named = afterSpecifierWord() || ATTRIBUTE_WORDS.has(text.slice(index + 1, end))

      if (specifiersOnly && !named) skip(index + 1, Math.min(end, text.length))

      index = end + 1
      token(char)
    } else if (char === '`') {
      keep = inCall()
      inTemplate = true
      index++
      literal = index
    } else if (char === '}' && open.length > 0 && open.at(-1)?.depth === 0) {
      // The end of a `${}`: back to the literal text of its template.
      keep = open.pop()?.keep ?? false
      inTemplate = true
      index++
      literal = index - 1
    } else if (char === '/' && regexAllowed()) {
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
      // A value: a `/` after it divides.
      token('regex')
    } else {
      const top = open.at(-1)

      if (top && char === '{') top.depth++
      else if (top && char === '}') top.depth--

      if (WORD.test(char)) {
        // A whole word at once, so each character is still read once.
        let end = index + 1

        while (end < text.length && WORD.test(text[end] ?? '')) end++

        token(text.slice(index, end))
        index = end
      } else {
        if (!/\s/.test(char)) token(char)

        index++
      }
    }
  }

  if (inTemplate && !keep) skip(literal, text.length)

  parts.push(text.slice(kept))

  return parts.join('')
}
