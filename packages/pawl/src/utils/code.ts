/**
 * The code of a JavaScript or TypeScript file, for line scans that look for imports: comments,
 * regular expressions and the text of template literals blanked out, offsets and lines kept.
 */

/** The keywords after which an expression starts, so a `/` starts a regular expression and a `<` JSX. */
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
  'else',
  'default',
  'extends'
])

/** The tokens after which a `/` divides: the end of a value, as `)`, `]`, a name, a number or a string. */
const VALUE_END: ReadonlySet<string> = new Set([')', ']', '"', "'", '`'])

/** The strings of an import attribute that set its resolution mode, which a scan of imports reads. */
const ATTRIBUTE_WORDS: ReadonlySet<string> = new Set(['resolution-mode', 'import', 'require'])

/** A line terminator, as automatic semicolon insertion counts one. */
const LINE_END = /[\n\r\u2028\u2029]/

/**
 * Past the whitespace and the `//` and `/* *\/` comments that start at `from`: where the next token
 * is, for a look-ahead. Each character is read once; a comment that does not close runs to the end.
 */
const pastTrivia = (text: string, from: number): number => {
  let at = from

  for (;;) {
    if (/\s/.test(text[at] ?? '')) {
      at++
    } else if (text[at] === '/' && text[at + 1] === '/') {
      while (at < text.length && !LINE_END.test(text[at] ?? '')) at++
    } else if (text[at] === '/' && text[at + 1] === '*') {
      const end = text.indexOf('*/', at + 2)

      at = end === -1 ? text.length : end + 2
    } else {
      return at
    }
  }
}

/**
 * A character of an identifier, a keyword or a number, by JavaScript's rules: `ID_Continue`, `$`,
 * ZWNJ and ZWJ, or a `\u` escape, as in `café` or `\u0061`. Sticky, so it reads at one offset only.
 */
const IDENTIFIER_PART = /[\p{ID_Continue}$\u200C\u200D]|\\u(?:[\da-fA-F]{4}|\{[\da-fA-F]{1,6}\})/uy

/** The first character of a JSX element's name: `ID_Start`, `$` or `_`. Sticky, as above. */
const IDENTIFIER_START = /[\p{ID_Start}$_]/uy

/** How long a match of a sticky pattern is at `at`, in code units: 0 when there is none. */
const lengthAt = (pattern: RegExp, text: string, at: number): number => {
  pattern.lastIndex = at

  return pattern.exec(text)?.[0].length ?? 0
}

/** How long the identifier character at `at` is: 2 for an astral one, 6 or more for an escape. */
const wordAt = (text: string, at: number): number => lengthAt(IDENTIFIER_PART, text, at)

/** Past the identifier, keyword or number that starts at `from`. */
const pastWord = (text: string, from: number): number => {
  let end = from
  let step = wordAt(text, end)

  while (step > 0) {
    end += step
    step = wordAt(text, end)
  }

  return end
}

/** A token ends with an identifier character, as a name, a keyword or a number does. */
const endsWord = (token: string): boolean => {
  const low = token.charCodeAt(token.length - 1)
  // The last character of an astral identifier, as `𝑥`, is two code units.
  const from = low >= 0xdc00 && low <= 0xdfff ? token.length - 2 : token.length - 1

  return from >= 0 && wordAt(token, from) > 0
}
/** A run of text with every character but line ends turned into a space, so offsets and lines stay. */
const blank = (text: string): string => text.replace(/[^\n]/g, ' ')

/**
 * An open `{}` the scan reads as code inside something else: a `${}` of a template literal, with
 * whether that template is kept, or a JSX expression, with where the JSX goes on after it and how
 * many of its elements are open. Each counts the braces of its own that are open.
 */
type Frame =
  | { kind: 'template'; depth: number; keep: boolean }
  | { kind: 'jsx'; depth: number; back: 'tag' | 'children'; elements: number; closing: boolean }

/** The keywords whose `()` holds a condition or a loop's head, after which a statement starts. */
const CONTROL: ReadonlySet<string> = new Set(['if', 'while', 'for', 'with'])

/** The keywords before a name that a `:` annotates with a type, as in `let value: <T>(x: T) => T`. */
const DECLARATIONS: ReadonlySet<string> = new Set(['let', 'const', 'var', 'using'])

/** The keywords that are no value, so an `as` after them is a name, as in `const as = 1`. */
const NOT_VALUES: ReadonlySet<string> = new Set([
  'const',
  'let',
  'var',
  'using',
  'function',
  'class',
  'interface',
  'type',
  'enum',
  'namespace',
  'module',
  'declare',
  'import',
  'export'
])

/** The first character of a line that goes on with the declaration on the line before, as `, b = 2`. */
const DECLARATION_GOES_ON = /[,.?:+\-*/%&|^=<>([`]/

/** The tokens before a mapped type's `?`, as `-?` in `{ [K in keyof T]-?: T[K] }`. */
const MAPPED: ReadonlySet<string> = new Set(['-', '+'])

/**
 * A token that ends a member's name in an interface, a class or an object type: a name or a
 * keyword, as `in` or `get`, a number, a quoted name's closing quote, or a computed name's `]`.
 */
const memberName = (token: string): boolean => endsWord(token) || token === "'" || token === '"' || token === ']'

/** The tokens before a parameter's name or pattern: `(`, `,`, a rest's `...`, or a parameter property's modifier. */
const PARAMETER_BEFORE: ReadonlySet<string> = new Set([
  '(',
  ',',
  '...',
  'public',
  'private',
  'protected',
  'readonly',
  'override'
])

/** The tokens before a `type` keyword that starts a statement, as `type Name = string` does. */
const STATEMENT_BEFORE: ReadonlySet<string> = new Set([';', '{', '}', 'export', 'declare'])

/** The tokens before a method's name, in a class or an object literal, as in `{ factory(): T {} }`. */
const METHOD_BEFORE: ReadonlySet<string> = new Set([
  '{',
  '}',
  ';',
  ',',
  '*',
  'function',
  'static',
  'async',
  'get',
  'set',
  'public',
  'private',
  'protected',
  'readonly',
  'override',
  'abstract',
  'declare'
])

/** The tokens before an arrow function's `(`, as `= (value): T => value`. A `?` or `:` is not one: it is a conditional's. */
const ARROW_BEFORE: ReadonlySet<string> = new Set(['', '=', '(', ',', '[', 'return', 'async'])

/** The words of a type that a type goes on after, as `keyof` in `keyof Props`. */
const TYPE_OPERATORS: ReadonlySet<string> = new Set([
  'extends',
  'keyof',
  'infer',
  'readonly',
  'unique',
  'is',
  'asserts'
])

/** The first character of a line that goes on with the type on the line before, as `| B` in a union. */
const TYPE_GOES_ON = /[|&?:]/

/** The modifiers a type parameter can have before its name: `<const T,>`, `<in out T,>`. */
const MODIFIERS: ReadonlySet<string> = new Set(['const', 'in', 'out'])

/** The punctuation of a JSX element's name: a member name as `Foo.Bar` or a namespaced one as `svg:rect`. */
const TAG_PUNCTUATION = /[.:-]/

/** The start of a JSX element's name, or `>` for a fragment. */
const jsxStartAt = (text: string, at: number): boolean => text[at] === '>' || lengthAt(IDENTIFIER_START, text, at) > 0

/**
 * The code of a file with what cannot import anything blanked out: comments, the text of regular
 * expressions, and the literal text of template literals, except a template that `import(` or
 * `require(` takes as its specifier. The `${}` expressions of a template stay code, however deep
 * templates nest inside them: a stack keeps each open one and the braces open in it. With `jsx`, as
 * for a `.tsx` or `.jsx` file, the text of JSX elements and their string attributes blanks too,
 * while their `{}` expressions stay code, at any depth. A single linear pass that reads quoted
 * strings as they are, so a `//`, a brace or a quote in a string or a comment is not mistaken for
 * code. A string ends at its line's end, so a quote the pass misreads costs one line at most. With
 * `specifiersOnly`, as a scan of imports asks, the text of a string blanks too, unless it is a
 * module specifier or a `resolution-mode` word. Whether a string or template names a module, a
 * `/` starts a regular expression and a `<` starts JSX is decided by the tokens before it, past
 * whitespace and comments.
 */
export const codeOf = (
  text: string,
  { specifiersOnly = false, jsx = false }: { specifiersOnly?: boolean; jsx?: boolean } = {}
): string => {
  const parts: string[] = []
  let kept = 0
  // The last two tokens of code, past whitespace and comments: a keyword, a word or one punctuation
  // character. What a string or template follows decides whether it names a module.
  let last = ''
  let beforeLast = ''
  // The token before those two: a `.` there makes `import(` or `require(` a method call, as
  // `registry.import(` or `mock?.require(`, which names no module.
  let thirdLast = ''
  // A line ends between the last token and the next, in whitespace or a comment: no `++`, `--` or
  // non-null `!` can follow a value across it, as automatic semicolon insertion rules.
  let lineBreak = false
  // The brackets open in code. A `(` is marked `control` when it holds an `if`, `while`, `for` or
  // `with` head, so that a statement, not a value, starts after its `)`; `function` when it holds
  // the parameters of a function or a method, and `arrow` when it may hold an arrow function's, so
  // that a `:` after its `)` starts a return type. A `{` is marked `members` when it holds the
  // members of an interface, a class or an object type, whose `:` gives a member its type.
  // Inside a type, `<` opens type arguments or parameters too, so a `,` or `=` in them stays in it.
  // A `{` or `[` is marked `pattern` when it is the pattern of a declaration or a parameter, so that a
  // `:` after its close gives the pattern a type, as in `const {id}: Props = props`.
  const brackets: ('control' | 'function' | 'arrow' | 'members' | 'pattern' | '(' | '[' | '{' | '<')[] = []
  // The depth of brackets at which an `interface` or a `class` waits for the `{` of its body.
  let bodyHead: number | undefined
  // A member of the innermost `members` brace has an initializer, as `x = ready ? a : b` in a class.
  let initializer = false
  // A type starts at the next token, after the `:` of an annotation. A `type` keyword starts a
  // statement, then names an alias that waits for its `=`. The `)` of parameters was the last
  // token, so a `:` starts a return type.
  let typeNext = false
  let typeKeyword = false
  let aliasNamed = false
  let returnNext: 'function' | 'arrow' | undefined
  // The type being read, of an alias, an annotation or a return, with the depth of brackets it is
  // read at: no `<` in it, at any depth, starts JSX, as in `type Identity = <T>(value: T) => T` or
  // `let all: Array<<T>(value: T) => T>`. It ends only at its own depth. A line ends after a whole type at
  // its depth, and the next line decides whether the type goes on.
  // Type arguments after a value, as `identity<string>(x)`, are typed too, and keep what the `(`
  // after them holds; when they turn out to be a comparison, as `a < b ? x : y`, they close.
  let typed:
    | { depth: number; kind: 'alias' | 'annotation' | 'assertion' | 'function' | 'arrow' }
    | { depth: number; kind: 'arguments'; callee: 'function' | 'arrow' | '(' }
    | undefined
  let typeBreak = false
  let argumentsBreak = false
  let argumentsExtend = false
  // The type after `as` or `satisfies` holds an `extends`, so its `?` is a conditional type's.
  let assertionExtends = false
  // What the next `(` holds, after the type arguments of a function's name, as `function f<T>(`.
  let parenNext: 'function' | 'arrow' | '(' | undefined
  // A binding pattern or a definitely assigned name, as `let x!`, was the last token, so a `:` is an annotation.
  let bindingEnds = false
  // The depth of brackets of the `const`, `let`, `var` or `using` statement being read, whose
  // top-level `,` starts another declarator, as `b` in `const a = 1, b: T = x`. A line end after a
  // whole value ends it unless the next line goes on, as with `,`.
  let declaring: number | undefined
  let declaringBreak = false
  const token = (value: string): void => {
    thirdLast = beforeLast
    beforeLast = last
    last = value
    lineBreak = false
    typeNext = false
    typeKeyword = false
    returnNext = undefined
    parenNext = undefined
    bindingEnds = false
  }
  // An expression can start here: at the start, after a keyword that begins an expression, and
  // after punctuation that is not the end of a value. After a name, a number or `)` it cannot.
  // A keyword after `.` is a property, as `obj.default < b`, and ends a value as any name does.
  const expressionStarts = (): boolean =>
    last === '' || (REGEX_KEYWORDS.has(last) && beforeLast !== '.') || (!VALUE_END.has(last) && !endsWord(last))
  // A type is whole after the last token: a name, a literal, or a closing bracket, as `}` of an
  // object type or `>` of type arguments; not after an operator, as `|`, `=>` or `keyof`.
  const typeWhole = (): boolean =>
    (!expressionStarts() && !TYPE_OPERATORS.has(last)) || last === '}' || (last === '>' && beforeLast !== '=')
  // The type being read is at the depth of brackets open now.
  const typedHere = (): boolean => typed?.depth === brackets.length
  // What a `(` holds, by the tokens before it: an `if` or a loop's head, a function's or a method's
  // parameters, maybe an arrow function's, or anything else.
  const parenKind = (): 'control' | 'function' | 'arrow' | '(' => {
    const name = endsWord(last) && !REGEX_KEYWORDS.has(last)

    if ((CONTROL.has(last) && beforeLast !== '.') || (last === 'await' && beforeLast === 'for')) return 'control'
    if (last === 'function' || (name && METHOD_BEFORE.has(beforeLast))) return 'function'
    if (memberName(last) && brackets.at(-1) === 'members' && !initializer) return 'function'

    return ARROW_BEFORE.has(last) ? 'arrow' : '('
  }
  // The `<` open now is that of type arguments after a value, at their own depth.
  const argumentsHere = (): boolean =>
    typed?.kind === 'arguments' && brackets.length === typed.depth + 1 && brackets.at(-1) === '<'
  // Type arguments after a value that are a comparison after all: the `<` closes, and code goes on.
  const comparison = (): void => {
    brackets.pop()
    typed = undefined
    argumentsBreak = false
  }
  // A `:` that gives a type: after the name a `let`, `const` or `var` declares, or after a
  // parameter's name, optional or not, right inside `(` or after a `,` there. A `:` of an object
  // literal or of a conditional is none.
  // A declarator's name follows this token: a declaration keyword, or a `,` of the declaration's own.
  const declaratorBefore = (before: string): boolean =>
    DECLARATIONS.has(before) || (before === ',' && declaring !== undefined && declaring === brackets.length)
  const annotates = (): boolean => {
    const name = endsWord(last) && !REGEX_KEYWORDS.has(last)

    if (name && declaratorBefore(beforeLast)) return true
    const inside = brackets.at(-1)

    // A member's name, optional or an index signature, in an interface, a class or an object type;
    // not a conditional in a class field's initializer.
    if (inside === 'members') {
      return !initializer && (memberName(last) || (last === '?' && (memberName(beforeLast) || MAPPED.has(beforeLast))))
    }

    if (inside !== '(' && inside !== 'function' && inside !== 'arrow') return false

    return (name && PARAMETER_BEFORE.has(beforeLast)) || (last === '?' && endsWord(beforeLast))
  }
  // A `{` or `[` here starts a binding pattern: after `const`, `let` or `var`, or as a parameter.
  const patternStarts = (): boolean => {
    const inside = brackets.at(-1)
    const parameter = inside === '(' || inside === 'function' || inside === 'arrow'

    return (
      (DECLARATIONS.has(last) && last !== 'using' && beforeLast !== '.') ||
      (last === ',' && declaring === brackets.length) ||
      (parameter && (last === '(' || last === ',' || last === '...'))
    )
  }
  // One punctuation character of code, kept track of: the brackets it opens and closes, and the
  // start and end of a type it marks.
  const punctuation = (char: string, next: string | undefined): void => {
    // An annotation's type ends at its own depth at a `,` or an `=` that is no `=>`, as the next
    // parameter or an initializer starts.
    if (typed?.kind === 'annotation' && typedHere() && (char === ',' || (char === '=' && next !== '>'))) {
      typed = undefined
    }

    // The type after `as` or `satisfies` ends at its depth where the expression goes on: a `;`, a
    // `,`, an `=`, a conditional's `?` or `:`, or an operator no type has, as in `x as T && <div />`.
    if (
      typed?.kind === 'assertion' &&
      typedHere() &&
      (char === ';' ||
        char === ',' ||
        char === ':' ||
        (char === '=' && next !== '>') ||
        (char === '?' && !assertionExtends) ||
        '+-*/%^~!'.includes(char) ||
        ((char === '&' || char === '|') && next === char))
    ) {
      typed = undefined
    }

    // An operator no type has, at the depth of type arguments after a value: a comparison after all.
    if (
      argumentsHere() &&
      (char === ';' ||
        (char === '?' && !argumentsExtend) ||
        '+-*/%^~!'.includes(char) ||
        (char === '=' && next === '=') ||
        ((char === '&' || char === '|') && next === char))
    ) {
      comparison()
    }

    if (char === '<' && typed !== undefined) {
      brackets.push('<')
    } else if (char === '<' && !expressionStarts()) {
      // A `<` after a value is never JSX: type arguments, as `identity<<T>(x: T) => T>`, or a comparison.
      const callee = parenKind()

      typed = { depth: brackets.length, kind: 'arguments', callee: callee === 'control' ? '(' : callee }
      argumentsExtend = false
      brackets.push('<')
    } else if (char === '>' && last !== '=' && brackets.at(-1) === '<') {
      brackets.pop()

      if (typed?.kind === 'arguments' && typedHere()) {
        // The end of type arguments after a value: the `(` after them holds what it would without them.
        const callee = typed.callee

        typed = undefined
        token(char)
        parenNext = callee

        return
      }
    } else if (char === '(') {
      brackets.push(parenNext ?? parenKind())
    } else if (char === '[') {
      brackets.push(patternStarts() ? 'pattern' : char)
    } else if (char === '{') {
      // The body of a function after its return type, as `(): T {`; a `{` after `:` or `|` is an object type.
      if ((typed?.kind === 'function' || typed?.kind === 'arrow') && typedHere() && typeWhole()) typed = undefined

      // The body of an interface or a class, or an object type after an annotation's `:`.
      const members = bodyHead === brackets.length || typeNext || typed !== undefined

      if (bodyHead === brackets.length) bodyHead = undefined

      if (members) brackets.push('members')
      else brackets.push(patternStarts() ? 'pattern' : char)

      if (members) initializer = false
    } else if (char === ')' || char === ']' || char === '}') {
      // A `<` a type left open, as a misread comparison would, closes with the bracket around it.
      while (brackets.at(-1) === '<') brackets.pop()

      const opened = brackets.pop()

      if (typed !== undefined && brackets.length < typed.depth) typed = undefined
      if (char === '}' && bodyHead !== undefined && brackets.length < bodyHead) bodyHead = undefined
      if (declaring !== undefined && brackets.length < declaring) declaring = undefined
      if (opened === 'control') {
        // A statement starts after the head of an `if` or a loop, as after a `;`.
        token(';')

        return
      }

      if (opened === 'function' || opened === 'arrow') {
        token(char)
        returnNext = opened

        return
      }

      if (opened === 'pattern') {
        token(char)
        bindingEnds = true

        return
      }
    } else if (char === ';' || char === ',') {
      // The next member of an interface, a class or an object type.
      if (brackets.at(-1) === 'members') initializer = false
      if (char === ',') {
        token(char)

        return
      }

      aliasNamed = false
      bodyHead = undefined

      if (typedHere()) typed = undefined
      if (declaring === brackets.length) declaring = undefined
    } else if (char === '=' && aliasNamed) {
      aliasNamed = false
      typed = { depth: brackets.length, kind: 'alias' }
    } else if (char === '=' && brackets.at(-1) === 'members') {
      initializer = true
    } else if (char === '>' && last === '=' && typed?.kind === 'arrow' && typedHere()) {
      // The `=>` of an arrow function ends its return type.
      typed = undefined
    } else if (char === ':') {
      // A `:` in a class head is none, as `{ class: 1 }` shows.
      bodyHead = undefined

      const annotation = annotates() || bindingEnds
      const returns = returnNext

      token(char)
      typeNext = annotation

      if (returns !== undefined && typed === undefined) typed = { depth: brackets.length, kind: returns }
      else if (annotation && typed === undefined) typed = { depth: brackets.length, kind: 'annotation' }

      return
    }

    token(char)
  }
  // Right after `import(` or `require(`, as a module specifier is: not a method of that name, as
  // `registry.import(`, after a `.` or `?.`.
  const inCall = (): boolean =>
    last === '(' && (beforeLast === 'import' || beforeLast === 'require') && thirdLast !== '.'
  // Right after `from`, `import` or one of those calls, none of them a property, as `Array.from`.
  const afterSpecifierWord = (): boolean => ((last === 'from' || last === 'import') && beforeLast !== '.') || inCall()
  const skip = (from: number, to: number): void => {
    if (to <= from) return

    parts.push(text.slice(kept, from), blank(text.slice(from, to)))
    kept = to
  }
  // A type parameter list in a .tsx file, not JSX, as TypeScript tells them apart: after `<` and a
  // name comes `,`, `=` for a default, or `extends`, or the name is a `const`, `in` or `out`
  // modifier followed by another name, as `<T,>`, `<T = unknown>`, `<T extends U>` or `<const T,>`.
  // `<T>` alone is JSX. The look-ahead reads one or two names and the whitespace and comments after
  // them only.
  const typeParameters = (at: number): boolean => {
    const word = (from: number): number => pastWord(text, from)
    // Whitespace and comments may come after the `<` too, as in `< /* c */ T,>`.
    const nameStart = pastTrivia(text, at + 1)
    const nameEnd = word(nameStart)

    if (nameEnd === nameStart) return false

    const after = pastTrivia(text, nameEnd)
    const name = text.slice(nameStart, nameEnd)

    if (MODIFIERS.has(name) && after > nameEnd && word(after) > after) return true

    const extendsEnd = after + 'extends'.length

    return (
      text[after] === ',' ||
      (text[after] === '=' && text[after + 1] !== '>') ||
      (text.startsWith('extends', after) && wordAt(text, extendsEnd) === 0)
    )
  }
  // Type arguments or parameters start at `at`, not a `<<` shift: `<` and a name that `>` or `,`
  // follows, past whitespace and comments, or type parameters, as in `identity<<T>(x: T) => T>`.
  const typeListAt = (at: number): boolean => {
    const nameStart = pastTrivia(text, at + 1)
    const nameEnd = pastWord(text, nameStart)

    if (nameEnd === nameStart) return false

    const after = text[pastTrivia(text, nameEnd)]

    return after === '>' || after === ',' || typeParameters(at)
  }
  // Past an opening tag's name and its type arguments, as `<Select<Option>` or `<Map<K, Set<V>>>`:
  // the `>` of a type argument does not end the tag. `=>` inside them is an arrow, not an end.
  const pastTagName = (from: number): number => {
    let at = from

    const tagStep = (): number => (TAG_PUNCTUATION.test(text[at] ?? '') ? 1 : wordAt(text, at))
    let step = tagStep()

    while (step > 0) {
      at += step
      step = tagStep()
    }

    // Whitespace and comments may come between the name and its type arguments, as `<Select <Option>`.
    at = pastTrivia(text, at)

    if (text[at] !== '<') return at

    let depth = 0

    for (; at < text.length; at++) {
      const current = text[at]

      if (current === '"' || current === "'" || current === '`') {
        // A quoted literal type, as `'>'`, holds no bracket; a quote that does not close ends at its line's end.
        at++

        while (at < text.length && text[at] !== current && (current === '`' || !LINE_END.test(text[at] ?? ''))) {
          at += text[at] === '\\' ? 2 : 1
        }

        continue
      }

      const trivia = pastTrivia(text, at)

      if (trivia > at) {
        // Whitespace and comments, as `/* > */`, hold no bracket.
        at = trivia - 1

        continue
      }

      if (current === '<') depth++
      else if (current === '>' && text[at - 1] !== '=') depth--

      if (depth === 0) return at + 1
    }

    return at
  }
  const open: Frame[] = []
  // What the pass is reading: code, the literal text of a template, a JSX tag or JSX children.
  let mode: 'code' | 'template' | 'tag' | 'children' = 'code'
  // The template being read is kept, from `literal`.
  let keep = false
  let literal = 0
  // The JSX being read: how many of its elements are open, whether the tag closes one, and where its text starts.
  let elements = 0
  let closing = false
  let textStart = 0
  let index = 0
  // A JSX element ends: back to code, or to the children of the one it is in.
  const endElement = (): void => {
    if (elements === 0) {
      mode = 'code'
      // A value: a `/` or `<` after it is an operator.
      token(')')
    } else {
      mode = 'children'
      textStart = index
    }
  }

  while (index < text.length) {
    const char = text[index] ?? ''
    const next = text[index + 1]

    if (declaringBreak && mode === 'code' && !/\s/.test(char) && !(char === '/' && (next === '/' || next === '*'))) {
      declaringBreak = false

      // A declaration goes on past its line only with a token that continues it, as `,` does.
      if (!DECLARATION_GOES_ON.test(char)) declaring = undefined
    }

    if (typeBreak && mode === 'code' && !/\s/.test(char) && !(char === '/' && (next === '/' || next === '*'))) {
      typeBreak = false

      // A type goes on past its line only with an operator that continues it, as `| B` does.
      if (!TYPE_GOES_ON.test(char) && !(char === '=' && next === '>')) typed = undefined
    }

    if (argumentsBreak && mode === 'code' && !/\s/.test(char) && !(char === '/' && (next === '/' || next === '*'))) {
      argumentsBreak = false

      // Type arguments go on past a line only with `>`, `,`, `|`, `&` or `=>`; a comparison does not.
      if (argumentsHere() && !/[>,|&]/.test(char) && !(char === '=' && next === '>')) comparison()
    }

    if (mode === 'template') {
      if (char === '\\') {
        index += 2
      } else if (char === '`' || (char === '$' && next === '{')) {
        const interpolation = char === '$'
        const to = interpolation ? index + 2 : index

        if (!keep) skip(literal, to)
        if (interpolation) open.push({ kind: 'template', depth: 0, keep })

        mode = 'code'
        index = to + (interpolation ? 0 : 1)
        token(interpolation ? '{' : '`')
      } else {
        index++
      }
    } else if (mode === 'tag') {
      if (char === '"' || char === "'") {
        // A string attribute is text.
        let end = index + 1

        while (end < text.length && text[end] !== char) end++

        skip(index + 1, Math.min(end, text.length))
        index = end + 1
      } else if (char === '{') {
        open.push({ kind: 'jsx', depth: 0, back: 'tag', elements, closing })
        elements = 0
        mode = 'code'
        index++
        token('{')
      } else if (char === '/' && next === '>') {
        index += 2
        endElement()
      } else if (char === '>') {
        index++

        if (closing) {
          elements--
          endElement()
        } else {
          elements++
          mode = 'children'
          textStart = index
        }
      } else {
        index++
      }
    } else if (mode === 'children') {
      if (char === '{' || char === '<') {
        skip(textStart, index)

        if (char === '{') {
          open.push({ kind: 'jsx', depth: 0, back: 'children', elements, closing })
          elements = 0
          mode = 'code'
          index++
          token('{')
        } else {
          closing = next === '/'
          mode = 'tag'
          index = closing ? index + 2 : pastTagName(index + 1)
        }
      } else {
        index++
      }
    } else if (char === '/' && next === '/') {
      // A line comment ends at the first line terminator, which stays for the pass to read.
      let to = index + 2

      while (to < text.length && !LINE_END.test(text[to] ?? '')) to++

      skip(index, to)
      index = to
    } else if (char === '/' && next === '*') {
      const end = text.indexOf('*/', index + 2)
      const to = end === -1 ? text.length : end + 2

      if (LINE_END.test(text.slice(index, to))) lineBreak = true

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
      // An unclosed string ends at its line's end, which the pass has read past.
      lineBreak = text[end] === '\n'
    } else if (char === '`') {
      keep = inCall()
      mode = 'template'
      index++
      literal = index
    } else if (char === '}' && open.length > 0 && open.at(-1)?.depth === 0) {
      const frame = open.pop()

      index++

      if (frame?.kind === 'jsx') {
        // The end of a JSX expression: back to the tag or the children it is in, as they were.
        elements = frame.elements
        closing = frame.closing
        mode = frame.back
        textStart = index
      } else {
        // The end of a `${}`: back to the literal text of its template.
        keep = frame?.keep ?? false
        mode = 'template'
        literal = index - 1
      }
    } else if (
      jsx &&
      char === '<' &&
      expressionStarts() &&
      !typeNext &&
      typed === undefined &&
      jsxStartAt(text, pastTrivia(text, index + 1)) &&
      !typeParameters(index)
    ) {
      // Whitespace and comments may come after the `<`, as in `< /* c */ div>`; they are no code.
      const start = pastTrivia(text, index + 1)

      skip(index + 1, start)
      closing = false
      mode = 'tag'
      index = pastTagName(start)
    } else if (char === '/' && expressionStarts()) {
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
      // Without its closing slash it ends at its line's end, which the pass has read past.
      lineBreak = text[end] === '\n'
    } else {
      const top = open.at(-1)

      if (top && char === '{') top.depth++
      else if (top && char === '}') top.depth--

      if (wordAt(text, index) > 0) {
        // A whole word at once, so each character is still read once.
        const end = pastWord(text, index)

        const word = text.slice(index, end)

        // A `type` keyword that starts a statement, followed by a name on its line, names an alias;
        // `type` as a value, as in `const kind = type`, does not.
        const statement = last === '' || STATEMENT_BEFORE.has(last) || (lineBreak && !expressionStarts())

        if (word === 'from') aliasNamed = false
        else if (typeKeyword && !lineBreak && typed === undefined) aliasNamed = true

        // `extends` in type arguments starts a conditional type, whose `?` is no comparison's; `in` and
        // `instanceof` are operators no type has.
        if (argumentsHere() && word === 'extends') argumentsExtend = true
        else if (argumentsHere() && (word === 'in' || word === 'instanceof')) comparison()

        const asserted = typed?.kind === 'assertion' && typedHere()

        if (asserted && word === 'extends') assertionExtends = true
        else if (asserted && (word === 'in' || word === 'instanceof')) typed = undefined

        // `as` or `satisfies` after a value, an object literal's `}` too, starts a type, as in
        // `{} as { create: <T>(v: T) => T }`;
        // not as a property, as `x.as`, or a name, as `const as` or `import { a as b }` keep it.
        const assertion =
          (word === 'as' || word === 'satisfies') &&
          typed === undefined &&
          beforeLast !== '.' &&
          (!expressionStarts() || last === '}') &&
          !NOT_VALUES.has(last)

        // An `interface` or a `class` waits for the `{` of its body at this depth.
        if ((word === 'interface' || word === 'class') && last !== '.') bodyHead = brackets.length

        token(word)
        typeKeyword = word === 'type' && statement

        if (DECLARATIONS.has(word) && beforeLast !== '.') {
          declaring = brackets.length
          declaringBreak = false
        }

        if (assertion) {
          typed = { depth: brackets.length, kind: 'assertion' }
          assertionExtends = false
        }

        index = end
      } else if ((char === '+' || char === '-') && next === char) {
        // `++` or `--`: after a value on the same line it is postfix and ends the value, as in
        // `count++ / 2`; before an operand, or on a new line, it is prefix, and an expression goes on.
        token(expressionStarts() || lineBreak ? char + char : 'postfix')
        index += 2
      } else if (char === '<' && typed === undefined && expressionStarts() && typeParameters(index)) {
        // The type parameters of a generic arrow function, as `<T,>(x: T): R => x`: a type, and the
        // `(` after them holds the arrow's parameters, so a return type may follow.
        typed = { depth: brackets.length, kind: 'arguments', callee: 'arrow' }
        argumentsExtend = false
        brackets.push('<')
        token('<')
        index++
      } else if (char === '<' && (next === '=' || (next === '<' && !expressionStarts() && !typeListAt(index + 1)))) {
        // `<=` or a `<<` shift: an operator, no type arguments.
        token('<')
        index += 2
      } else if (char === '!' && next !== '=' && !expressionStarts() && !lineBreak) {
        // `!` after a value on the same line is TypeScript's non-null assertion, as in `value! / 2`,
        // and ends the value; before an operand or on a new line it is a logical not, as in `!/re/`.
        // After a declared name, as `let x!: T`, it asserts definite assignment, and a type follows.
        const definite = declaratorBefore(beforeLast) && endsWord(last)

        token('postfix')
        bindingEnds = definite
        index++
      } else if (char === '.' && next === '.' && text[index + 2] === '.') {
        // A spread or a rest parameter's `...`, as one token.
        token('...')
        index += 3
      } else {
        if (LINE_END.test(char)) {
          lineBreak = true

          // A line that ends after a whole type at its depth may end it, as `type Props = {}` does;
          // the next line decides. A line that ends after `=` or `|` goes on with it.
          if (typedHere() && typeWhole()) typeBreak = true
          // A line that ends after a whole value in type arguments may show a comparison, as `a < b`.
          if (argumentsHere() && typeWhole()) argumentsBreak = true
          // A line that ends after a whole value may end a declaration, as automatic semicolon
          // insertion does; the next line decides.
          if (declaring === brackets.length && (!expressionStarts() || last === '}')) declaringBreak = true
          // A line that ends after a whole value ends a class field's initializer.
          if (brackets.at(-1) === 'members' && typeWhole()) initializer = false
        } else if (!/\s/.test(char)) {
          punctuation(char, next)
        }

        index++
      }
    }
  }

  if (mode === 'template' && !keep) skip(literal, text.length)
  if (mode === 'children') skip(textStart, text.length)

  parts.push(text.slice(kept))

  return parts.join('')
}
