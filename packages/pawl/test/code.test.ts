import { describe, expect, it } from 'vitest'
import { codeOf } from '../src/utils/code.ts'

describe('the code of a file', () => {
  it('leave strings and regular expressions that look like comments or quotes alone', () => {
    const code = codeOf("const url = 'http://x'\nconst re = /[\"'`]/g\nimport { x } from '@a/core'\n")

    expect(code.split('\n')[2]).toBe("import { x } from '@a/core'")
    expect(code.split('\n')[0]).toBe("const url = 'http://x'")
  })

  it('read templates nested in an interpolation, and braces and quotes inside one, without losing track', () => {
    const text = [
      ['const a = `x ', '${', '`y ', '${', "f({ k: '}' })} z`} w`"].join(''),
      "import { x } from '@a/core'",
      "const b = `from '@a/other'`",
      ''
    ].join('\n')
    const code = codeOf(text)
    const lines = code.split('\n')

    expect(code).toHaveLength(text.length)
    expect(lines[0]).toContain("f({ k: '}' })")
    expect(lines[0]).not.toContain('x ')
    // The literal text of the nested template is blanked too, around its own expression.
    expect(lines[0]).not.toContain('y ')
    expect(lines[0]).not.toContain(' z')
    expect(lines[1]).toBe("import { x } from '@a/core'")
    expect(lines[2]).not.toContain('@a/other')
  })

  it.each(['/', '`', '/*', "'", '\\', '//\n', '/[', '`${', '${`', '`${{', '`${(`', '}`'])(
    'are blanked in linear time, whatever the input: %j',
    unit => {
      const text = unit.repeat(200_000)
      const started = performance.now()

      expect(codeOf(text)).toHaveLength(text.length)
      expect(performance.now() - started).toBeLessThan(2000)
    }
  )
})

describe('the module strings of a file', () => {
  const kept = (text: string): string => codeOf(text, { specifiersOnly: true })

  it.each([
    ["import { x } from /* c */ '@a/core'\n", "'@a/core'"],
    ["const core = import(/* webpackChunkName: 'core' */ '@a/core')\n", "'@a/core'"],
    ["import { x } from // the core\n  '@a/core'\n", "'@a/core'"],
    ["const core = import(\n  /* x */ '@a/core'\n)\n", "'@a/core'"],
    ['const core = import(/* lazy */ `@a/core`)\n', '`@a/core`']
  ])('are found past comments between the keyword and the string: %s', (text, specifier) => {
    expect(kept(text)).toContain(specifier)
  })

  it.each([
    ["registry.import('@a/core')\n"],
    ["registry?.import('@a/core')\n"],
    ["registry. /* c */ require('@a/core')\n"],
    ["Array.from('@a/core')\n"]
  ])('are not what a method named import, require or from takes: %s', text => {
    expect(kept(text)).not.toContain('@a/core')
  })

  it.each([
    ["const all = [...require('@a/core')]\n"],
    ["import x = require('@a/core')\n"],
    ["const core = await import('@a/core')\n"]
  ])('are what a real import() or require() takes: %s', text => {
    expect(kept(text)).toContain('@a/core')
  })

  it('are no other strings', () => {
    expect(kept('const fixture = "import { x } from \'@a/core\'"\n')).not.toContain('@a/core')
    expect(kept("const label = 'from'\nconst other = '@a/core'\n")).not.toContain('@a/core')
  })
})

describe('line comments', () => {
  it.each([
    ['LF', '\n'],
    ['CRLF', '\r\n'],
    ['CR', '\r'],
    ['U+2028', '\u2028'],
    ['U+2029', '\u2029']
  ])('end at a %s line terminator, which stays, with the code after it', (_, end) => {
    const text = `// the runner${end}import { test } from 'node:test'${end}`
    const code = codeOf(text, { specifiersOnly: true })

    expect(code).toHaveLength(text.length)
    expect(code).not.toContain('the runner')
    expect(code).toContain(`${end}import { test } from 'node:test'`)
  })

  it('end at the first terminator, so a postfix after one is read as prefix', () => {
    const text = "count // c\u2028++/a'b/.lastIndex; import('@a/core')\n"
    const code = codeOf(text)

    expect(code).not.toContain("a'b")
    expect(code).toContain("import('@a/core')")
  })

  it.each(['//\r', '//\u2028', '// x'])('are read in linear time: %j', unit => {
    const text = unit.repeat(200_000)
    const started = performance.now()

    expect(codeOf(text)).toHaveLength(text.length)
    expect(performance.now() - started).toBeLessThan(2000)
  })
})

describe('regular expressions and division', () => {
  it.each([
    ["function f() { return /require('core')/ }\n", "require('core')"],
    ['function f() { throw /thrown/ }\n', 'thrown'],
    ['const kind = typeof /typed/\n', 'typed'],
    ['const ok = x instanceof /proto/.constructor\n', 'proto']
  ])('read a regular expression after a keyword: %s', (text, body) => {
    expect(codeOf(text)).not.toContain(body)
    expect(codeOf(text)).toHaveLength(text.length)
  })

  it.each(['const q = a / b / c\n', 'const half = f(x) / 2 / y\n', 'const r = list[0] / 2 / n\n'])(
    'leave a division alone: %s',
    text => {
      expect(codeOf(text)).toBe(text)
    }
  )

  it.each([
    "let count = 4; const half = count++ / 2; import('@a/core')\n",
    "let count = 4; const half = count-- / 2; import('@a/core')\n",
    "const half = list[0]++ / 2; import('@a/core')\n",
    "const half = f(x)! / 2; import('@a/core')\n",
    "const half = value! / 2; import('@a/core')\n",
    "const half = value!! / 2 / n; import('@a/core')\n",
    "const ok = value !== x / 2; import('@a/core')\n"
  ])('read a division after a postfix ++, -- or a non-null assertion: %s', text => {
    expect(codeOf(text)).toBe(text)
    expect(codeOf(text, { specifiersOnly: true })).toContain("import('@a/core')")
  })

  it.each([
    ["const ok = !/a'b/.test(x); import('@a/core')\n", "a'b"],
    ["const ok = !!/a'b/.test(x); import('@a/core')\n", "a'b"],
    ["const n = ++/a'b/.lastIndex; import('@a/core')\n", "a'b"],
    ["const n = --/a'b/.lastIndex; import('@a/core')\n", "a'b"],
    ["const n = a + ++/a'b/.lastIndex; import('@a/core')\n", "a'b"]
  ])('read a regular expression after a logical not or a prefix ++ or --: %s', (text, body) => {
    const code = codeOf(text)

    expect(code).not.toContain(body)
    expect(code).toHaveLength(text.length)
    expect(code).toContain("import('@a/core')")
  })

  it.each([
    ["count\n++/a'b/.lastIndex; import('@a/core')\n", "a'b"],
    ["count\n--/a'b/.lastIndex; import('@a/core')\n", "a'b"],
    ["count\r\n++/a'b/.lastIndex; import('@a/core')\n", "a'b"],
    ["count // the count\n++/a'b/.lastIndex; import('@a/core')\n", "a'b"],
    ["count /* the\n count */ ++/a'b/.lastIndex; import('@a/core')\n", "a'b"],
    ["value\n!/a'b/.test(x); import('@a/core')\n", "a'b"],
    ["const s = 'open\n++/a'b/.lastIndex; import('@a/core')\n", "a'b"]
  ])('read ++, -- or ! on a new line after a value as prefix, as semicolon insertion does: %j', (text, body) => {
    const code = codeOf(text)

    expect(code).not.toContain(body)
    expect(code).toHaveLength(text.length)
    expect(code).toContain("import('@a/core')")
  })

  it.each([
    "let count = 4; const half = count /* one */ ++ / 2; import('@a/core')\n",
    "const half = value /* not null */ ! / 2; import('@a/core')\n"
  ])('keep a postfix operator after a value on the same line, past a comment: %j', text => {
    const code = codeOf(text)

    expect(code).toContain(' / 2; ')
    expect(code).toContain("import('@a/core')")
  })

  it.each(['\n++', 'a\n++/', 'a/*\n*/++/', 'a\n!/'])(
    'are read in linear time after postfix and prefix operators: %j',
    unit => {
      const text = unit.repeat(200_000)
      const started = performance.now()

      expect(codeOf(text)).toHaveLength(text.length)
      expect(performance.now() - started).toBeLessThan(2000)
    }
  )
})

describe('the JSX of a .tsx or .jsx file', () => {
  const jsx = (text: string): string => codeOf(text, { jsx: true })

  it('is text, as an example of code in a <pre>', () => {
    const text = "export const View = () => <pre>require('@a/core')</pre>\n"

    expect(jsx(text)).not.toContain("require('@a/core')")
    expect(jsx(text)).toHaveLength(text.length)
  })

  it('keeps its {} expressions, at any depth, and blanks its string attributes', () => {
    const text = [
      'export const View = () => (',
      '  <div>',
      "    <span>{import('kept')}</span>",
      "    <p>text from 'blanked'</p>",
      '    <Foo label="attr" load={() => require(\'also-kept\')} />',
      "    <>{<b>{import('deep')}</b>}</>",
      '  </div>',
      ')',
      "import { after } from 'after'",
      ''
    ].join('\n')
    const code = jsx(text)

    for (const kept of ["import('kept')", "require('also-kept')", "import('deep')", "import { after } from 'after'"])
      expect(code).toContain(kept)
    for (const blanked of ["from 'blanked'", 'attr']) expect(code).not.toContain(blanked)
  })

  it('is no comparison or type argument, nor a generic arrow function', () => {
    for (const text of [
      'const y = foo<Bar>(x)\n',
      'const less = a < b && c > d\n',
      "const id = <T,>(x: T) => x\nimport { a } from 'b'\n",
      "const id = <T extends object>(x: T) => x\nimport { a } from 'b'\n"
    ])
      expect(jsx(text)).toBe(text)
  })

  it('is code in a .ts file, which has no JSX', () => {
    const text = 'const y = <Bar>value\n'

    expect(codeOf(text)).toBe(text)
  })
})

describe('type parameters in a .tsx file', () => {
  const jsx = (text: string): string => codeOf(text, { jsx: true })

  it.each([
    'const id = <T = unknown>(value: T) => value\n',
    'const id = <const T,>(value: T) => value\n',
    'const id = <in T,>(value: T) => value\n',
    'const id = <in out T,>(value: T) => value\n',
    'const id = <T extends A = B>(value: T) => value\n'
  ])('are no JSX, and code after them stays: %s', head => {
    const text = `${head}import { kept } from 'kept'\n`

    expect(jsx(text)).toBe(text)
  })

  it('leave <T>text</T> JSX', () => {
    expect(jsx("const view = <T>require('x')</T>\n")).not.toContain("require('x')")
  })
})

describe('JSX nested in an attribute and type arguments on a tag', () => {
  const jsx = (text: string): string => codeOf(text, { jsx: true })
  const after = "import { kept } from 'kept'"

  it('reads the tag an attribute element sits in as it was', () => {
    const code = jsx(`const view = <div icon={<span></span>}>hello</div>\n${after}\n`)

    expect(code).toContain(after)
    expect(code).not.toContain('hello')
  })

  it.each([
    '<Select<Option> value="x" />',
    "<Map<string, Set<T>>>{require('kept-call')}</Map>",
    '<Run<(value: number) => void> label="arrow" />'
  ])('skips type arguments after the tag name: %s', element => {
    const code = jsx(`const view = ${element}\n${after}\n`)

    expect(code).toContain(after)
    if (element.includes('kept-call')) expect(code).toContain("require('kept-call')")
  })
})

describe('types in a .tsx file', () => {
  const jsx = (text: string): string => codeOf(text, { jsx: true })
  const after = "export const load = () => import('@a/core')\n"

  it.each([
    'export type Identity = <T>(value: T) => T\n',
    'type Pair<T = unknown> = <U>(value: T) => U\n',
    'type Many =\n  | (<T>(value: T) => T)\n  | string\n',
    'type Box = {\n  map: <T>(value: T) => T\n}\n',
    'let pick: <T>(value: T) => T\n',
    'function apply(map: <T>(value: T) => T) {}\n',
    'function apply(first: number, map?: <T>(value: T) => T) {}\n'
  ])('have no JSX, and code after them stays: %j', head => {
    const text = `${head}${after}`

    expect(jsx(text)).toBe(text)
  })

  it.each([
    "type Name = string\nconst view = <T>require('x')</T>\n",
    "type Name = string; const view = <T>require('x')</T>\n",
    "const options = { view: <T>require('x')</T> }\n",
    "const view = ready ? null : <T>require('x')</T>\n",
    "import type Name from 'name'\nconst view = <T>require('x')</T>\n"
  ])('leave JSX outside a type alone: %j', text => {
    expect(jsx(text)).not.toContain("require('x')")
  })
})

describe('quoted type arguments on a tag', () => {
  const jsx = (text: string): string => codeOf(text, { jsx: true })
  const after = "import { kept } from 'kept'"

  it.each([
    "<Select<'>'> />",
    '<Select<">"> />',
    '<Select<`>`> />',
    '<Select</* > */ Option> />',
    "<Select<'a\\'>'> label='x' />"
  ])('skip a > in a quoted literal or a comment: %s', element => {
    const code = jsx(`const view = ${element}\n${after}\n`)

    expect(code).toContain(after)
  })
})

describe('the head of an if or a loop', () => {
  it.each([
    "if (ready) /require('node:test')/.test(text)\n",
    "while (ready) /a'b/.test(text)\n",
    "for (;;) /a'b/.test(text)\n",
    "for await (const line of lines) /a'b/.test(line)\n",
    "if (ready) {} else if ((a)) /a'b/.test(text)\n"
  ])('is followed by a statement, where a / starts a regular expression: %j', text => {
    const code = codeOf(text)

    expect(code).not.toContain("a'b")
    expect(code).not.toContain("require('node:test')")
    expect(code).toHaveLength(text.length)
  })

  it.each(['const half = item.if(x) / 2 / y\n', 'if ((a) / 2 / b) {}\n', 'while (f(a) / 2 / b) {}\n'])(
    'leaves a division in or after other parentheses alone: %j',
    text => {
      expect(codeOf(text)).toBe(text)
    }
  )

  it.each(['if(', ')', 'if()/', 'for(', "<A<'", '<A</*', '<A<//', 'type A=<', 'type A=(', 'let a:<', '(a:<'])(
    'is read in linear time, with types and tag type arguments: %j',
    unit => {
      const text = unit.repeat(200_000)
      const started = performance.now()

      expect(codeOf(text, { jsx: true })).toHaveLength(text.length)
      expect(performance.now() - started).toBeLessThan(2000)
    }
  )
})

describe('return types in a .tsx file', () => {
  const jsx = (text: string): string => codeOf(text, { jsx: true })
  const after = "export const load = () => import('@a/core')\n"

  it.each([
    'export function factory(): <T>(value: T) => T { return x => x }\n',
    'function factory(): { make: <T>(value: T) => T } { return { make: x => x } }\n',
    'function factory(): <T>(value: T) => T\n{\n  return x => x\n}\n',
    'const factory = (seed: number): <T>(value: T) => T => x => x\n',
    'class Maker {\n  factory(): <T>(value: T) => T {\n    return x => x\n  }\n}\n',
    'const maker = { factory(): <T>(value: T) => T { return x => x } }\n'
  ])('have no JSX, and code after them stays: %j', head => {
    const text = `${head}${after}`

    expect(jsx(text)).toBe(text)
  })

  it.each([
    "function view(): string { return '' }\nconst view = <T>require('x')</T>\n",
    "function view(): View { return <T>require('x')</T> }\n",
    "const view = ready ? (a) : <T>require('x')</T>\n",
    "const view = ready ? f(a) : <T>require('x')</T>\n",
    "const view = a ? b ? c : (d) : <T>require('x')</T>\n"
  ])('end at the body, and a conditional is no return type: %j', text => {
    expect(jsx(text)).not.toContain("require('x')")
  })
})

describe('the end of a type alias in a .tsx file', () => {
  const jsx = (text: string): string => codeOf(text, { jsx: true })

  it.each([
    "const type = 'button'\nconst kind = type\nconst view = <div>require('@a/core')</div>\n",
    "const kind = type; const view = <div>require('@a/core')</div>\n",
    "type Props = {}\nconst view = <div>require('@a/core')</div>\n",
    "type Props = { label: string }\nconst view = <div>require('@a/core')</div>\n",
    "type List = Array<string>\nconst view = <div>require('@a/core')</div>\n",
    "type Many =\n  | { a: string }\n  | <T>(v: T) => T\nconst view = <div>require('@a/core')</div>\n",
    "type Both = { a: string }\n  & { make: <T>(v: T) => T }\nconst view = <div>require('@a/core')</div>\n",
    "type Pick<T> = T extends string\n  ? <U>(v: U) => U\n  : never\nconst view = <div>require('@a/core')</div>\n"
  ])('comes before a later declaration, so its JSX is read: %j', text => {
    const code = jsx(text)

    expect(code).not.toContain("require('@a/core')")
    expect(code).toHaveLength(text.length)
  })

  it.each([
    "type Many =\n  | { a: string }\n  | <T>(v: T) => T\nexport const load = () => import('@a/core')\n",
    "export type Fn = <T>(v: T) => T\nexport const load = () => import('@a/core')\n",
    "declare type Fn = <T>(v: T) => T\nexport const load = () => import('@a/core')\n",
    "run()\ntype Fn = <T>(v: T) => T\nexport const load = () => import('@a/core')\n"
  ])('goes on over a union, an intersection or a conditional, and a declared alias is one: %j', text => {
    expect(jsx(text)).toBe(text)
  })

  it.each(['type A={}\n', 'type A=B\n|', 'type\n', 'type A=', 'function f():<', 'f():{', 'a?(b):<', '(a):b=>'])(
    'is found in linear time: %j',
    unit => {
      const text = unit.repeat(200_000)
      const started = performance.now()

      expect(codeOf(text, { jsx: true })).toHaveLength(text.length)
      expect(performance.now() - started).toBeLessThan(2000)
    }
  )
})

describe('members of an interface, a class or an object type in a .tsx file', () => {
  const jsx = (text: string): string => codeOf(text, { jsx: true })
  const after = "export const load = () => import('@a/core')\n"

  it.each([
    'export interface Factory { create: <T>(value: T) => T }\n',
    'interface Factory<T = unknown> extends Base, Other<T> {\n  name: string\n  create?: <T>(value: T) => T\n  [key: string]: <T>(value: T) => T\n  make(): <T>(value: T) => T\n}\n',
    'class Factory {\n  label = "factory"\n  create: <T>(value: T) => T = x => x\n}\n',
    'export default class extends Base implements Maker, Other {\n  static create?: <T>(value: T) => T\n}\n',
    'let factory: { create: <T>(value: T) => T; name: string }\n',
    'function use(factory: { create: <T>(value: T) => T }) {}\n'
  ])('have types, not JSX, and code after them stays: %j', head => {
    const text = `${head}${after}`

    expect(jsx(text)).toBe(text)
  })

  it.each([
    "const options = { view: <T>require('x')</T> }\n",
    "const options = { class: 'a', nested: { view: <T>require('x')</T> } }\n",
    "class View {\n  view = ready ? null : <T>require('x')</T>\n}\n",
    "class View {\n  render() { return ready ? a : <T>require('x')</T> }\n}\n",
    "interface Props { label: string }\nconst view = <T>require('x')</T>\n"
  ])('leave JSX in an object literal, a class field or a method alone: %j', text => {
    expect(jsx(text)).not.toContain("require('x')")
  })
})

describe('type arguments after a tag name and trivia', () => {
  const jsx = (text: string): string => codeOf(text, { jsx: true })
  const after = "import { kept } from 'kept'"

  it.each([
    '<Select <Option> value="x" />',
    '<Select\n  <Option>\n  value="x" />',
    '<Select /* the option */ <Option> value="x" />',
    '<Select // the option\n  <Option> value="x" />'
  ])('are skipped: %j', element => {
    expect(jsx(`const view = ${element}\n${after}\n`)).toContain(after)
  })

  it('leave a tag without them, past a comment, as it was', () => {
    const code = jsx(`const view = <Select /* c */ value="x">hello</Select>\n${after}\n`)

    expect(code).toContain(after)
    expect(code).not.toContain('hello')
  })

  it.each(['<A ', '<A /**/', '<A //\n', 'interface A{a:', 'class A{a=b?c:', 'let a:{b:<'])(
    'are read in linear time: %j',
    unit => {
      const text = unit.repeat(200_000)
      const started = performance.now()

      expect(codeOf(text, { jsx: true })).toHaveLength(text.length)
      expect(performance.now() - started).toBeLessThan(2000)
    }
  )
})

describe('nested types in a .tsx file', () => {
  const jsx = (text: string): string => codeOf(text, { jsx: true })
  const after = "export const load = () => import('@a/core')\n"

  it.each([
    'export let callbacks: Array<<T>(value: T) => T>;\n',
    'let byName: Map<string, <T>() => T>\n',
    'let later: Promise<Array<<T>(x: T) => T>>\n',
    'let box: { a: Array<<T>() => T> }\n',
    'function use(all: Map<string, <T>() => T>, other: Array<<T>(x: T) => T>) {}\n',
    'type Pairs = [Array<<T>() => T>, { b: Set<<U>(u: U) => U> }]\n',
    'interface Store { all: Record<string, Array<<T>(x: T) => T>> }\n',
    'function make(): Promise<Array<<T>(x: T) => T>> { return load() }\n'
  ])('have no JSX at any depth, and code after them stays: %j', head => {
    const text = `${head}${after}`

    expect(jsx(text)).toBe(text)
  })

  it.each([
    "let view: View = <T>require('x')</T>\n",
    "let all: Array<string> = [], view = <T>require('x')</T>\n",
    "function use(a: Map<string, number>, b = <T>require('x')</T>) {}\n",
    "const handler = (a: Array<number>) => <T>require('x')</T>\n",
    "let count: number\nconst view = <T>require('x')</T>\n"
  ])('end at their own depth, so JSX after them is read: %j', text => {
    expect(jsx(text)).not.toContain("require('x')")
  })

  it.each(['let a:Array<', 'let a:Array<<T>()=>T>', 'let a:b<c,', 'let a:(<', 'f(a:<,)'])(
    'are read in linear time: %j',
    unit => {
      const text = unit.repeat(200_000)
      const started = performance.now()

      expect(codeOf(text, { jsx: true })).toHaveLength(text.length)
      expect(performance.now() - started).toBeLessThan(2000)
    }
  )
})

describe('comments in a look-ahead of a .tsx file', () => {
  const jsx = (text: string): string => codeOf(text, { jsx: true })
  const after = "export const load = () => import('@a/core')\n"

  it.each([
    'export const id = <T /* comment */,>(value: T) => value\n',
    'export const id = <T // comment\n,>(value: T) => value\n',
    'export const id = <T /* comment */ extends unknown>(value: T) => value\n',
    'export const id = <T /* comment */ = unknown>(value: T) => value\n',
    'export const id = <const /* comment */ T,>(value: T) => value\n',
    'export const v = <Select /* comment */ <string> label="x" />\n',
    'export const v = <Select<string /* > */> label="x" />\n',
    'export const all = identity< /* comment */ <T>(x: T) => T>(x => x)\n'
  ])('are skipped at each look-ahead: %j', head => {
    const text = `${head}${after}`

    expect(jsx(text)).toContain("import('@a/core')")
  })

  it('leave <T /* comment */>text</T> JSX', () => {
    expect(jsx("const view = <T /* comment */>require('x')</T>\n")).not.toContain("require('x')")
  })

  it.each([
    'export const id = < /* c */ T,>(v: T): T => v\n',
    'export const id = < // c\n T,>(v: T): T => v\n',
    'export const id = < /* c */ const T,>(v: T): T => v\n',
    'export const id = < /* c */ T extends unknown>(v: T): T => v\n',
    'export const all = identity<< /* c */ T>(x: T) => T>(x => x)\n'
  ])('are skipped right after the <: %j', head => {
    const code = jsx(`${head}${after}`)

    expect(code).toMatch(/\(\w: T\)(?:: T)? => \w/)
    expect(code).toContain(after)
  })

  it.each([
    "const view = < /* c */ div>require('x')</div>\n",
    "const view = < // c\n div>require('x')</div>\n",
    "const view = < /* c */ T>require('x')</T>\n",
    "const view = < /* c */ >require('x')</>\n"
  ])('leave JSX with a comment right after the < as JSX: %j', text => {
    const code = jsx(`${text}${after}`)

    expect(code).not.toContain("require('x')")
    expect(code).not.toContain('/* c */')
    expect(code).toContain("import('@a/core')")
    expect(code).toHaveLength(text.length + after.length)
  })

  it.each(['< ', '< /**/', '< //\n', '<< /**/'])('right after the < are read in linear time: %j', unit => {
    const text = unit.repeat(200_000)
    const started = performance.now()

    expect(codeOf(text, { jsx: true })).toHaveLength(text.length)
    expect(performance.now() - started).toBeLessThan(2000)
  })
})

describe('type arguments after a value in a .tsx file', () => {
  const jsx = (text: string): string => codeOf(text, { jsx: true })
  const after = "export const load = () => import('@a/core')\n"

  it.each([
    'export const all = identity<<T>(x: T) => T>(x => x)\n',
    'export const one = identity<string>(x)\n',
    'export const byName = new Map<string, <T>() => T>()\n',
    'export const pair = f<<T>(x:T)=>T, number>(g)\n',
    'export const deep = f<Array<<T>(x: T) => T>>(g)\n',
    'export const pick = f<T extends string ? <U>() => U : never>(g)\n',
    'export function make<T>(value: T): <U>(x: U) => U { return x => x }\n',
    'export const n = a << 2, m = a <= b\n'
  ])('have no JSX, and code after them stays: %j', head => {
    const text = `${head}${after}`

    expect(jsx(text)).toBe(text)
  })

  it.each([
    "const view = a < b ? <X>require('x')</X> : null\n",
    "if (a < b) { return <X>require('x')</X> }\n",
    "const ok = a < b && <X>require('x')</X>\n",
    "for (let i = 0; i < n; i++) { list.push(<X>require('x')</X>) }\n",
    "const less = a < b\nconst view = <X>require('x')</X>\n",
    "const less = a < b;\nconst view = <X>require('x')</X>\n",
    "const ok = a < b || <X>require('x')</X>\n",
    "const ok = a < b === <X>require('x')</X>\n",
    "const less = a << b\nconst view = <X>require('x')</X>\n"
  ])('read JSX after a comparison: %j', text => {
    expect(jsx(text)).not.toContain("require('x')")
  })

  it.each(['a<', 'a<b', 'a<b\n', 'a<<', 'a<<b>', 'f<<T>(x:T)=>T>(', 'a</**/', 'a<b ?', '<T /**/'])(
    'are read in linear time: %j',
    unit => {
      const text = unit.repeat(200_000)
      const started = performance.now()

      expect(codeOf(text, { jsx: true })).toHaveLength(text.length)
      expect(performance.now() - started).toBeLessThan(2000)
    }
  )
})

describe('keywords before JSX in a .tsx file', () => {
  const jsx = (text: string): string => codeOf(text, { jsx: true })

  it.each([
    "export default <pre>import('@a/core')</pre>\n",
    "function f() { return <X>require('x')</X> }\n",
    "function f() { throw <X>require('x')</X> }\n",
    "function* f() { yield <X>require('x')</X> }\n",
    "async function f() { await <X>require('x')</X> }\n",
    "const kind = typeof <X>require('x')</X>\n",
    "const none = void <X>require('x')</X>\n",
    "const gone = delete <X>require('x')</X>\n",
    "switch (a) { case <X>require('x')</X>: break }\n",
    "const has = 'a' in <X>require('x')</X>\n",
    "for (const a of <X>require('x')</X>) {}\n",
    "const made = new <X>require('x')</X>\n",
    "if (a) b(); else <X>require('x')</X>\n",
    "do <X>require('x')</X>; while (a)\n",
    "class A extends <X>require('x')</X> {}\n",
    "const is = a instanceof <X>require('x')</X>\n",
    "const view = () => <X>require('x')</X>\n",
    "export = <X>require('x')</X>\n"
  ])('mask the JSX text after it: %j', text => {
    const code = jsx(text)

    expect(code).not.toContain("require('x')")
    expect(code).not.toContain("import('@a/core')")
    expect(code).toHaveLength(text.length)
  })

  it.each([
    "const less = obj.default < b ? <X>require('x')</X> : null\n",
    "const less = obj?.return < b ? <X>require('x')</X> : null\n"
  ])('read a keyword after a dot as a property, so < compares: %j', text => {
    expect(jsx(text)).not.toContain("require('x')")
  })

  it.each([
    'const half = obj.default / 2 / n\n',
    'const half = obj.return / 2 / n\n',
    'const less = obj.default < b\n'
  ])('read a / or < after a keyword property as an operator: %j', text => {
    expect(jsx(text)).toBe(text)
  })

  it.each([
    "export const f = x as <T>(v: T) => T\nexport const load = () => import('@a/core')\n",
    "export const all = x satisfies Array<<T>(v: T) => T>\nexport const load = () => import('@a/core')\n",
    "export default <T,>(v: T) => v\nexport const load = () => import('@a/core')\n",
    "export default /require('x')/\nexport const load = () => import('@a/core')\n"
  ])('read the type after as or satisfies, and type parameters after default, as no JSX: %j', text => {
    const code = jsx(text)

    expect(code).toContain("import('@a/core')")
    expect(code).not.toContain("require('x')")
  })

  it.each(['default<', 'a.default<b', 'extends<', 'as<'])('are read in linear time: %j', unit => {
    const text = unit.repeat(200_000)
    const started = performance.now()

    expect(codeOf(text, { jsx: true })).toHaveLength(text.length)
    expect(performance.now() - started).toBeLessThan(2000)
  })
})

describe('identifiers beyond ASCII', () => {
  const jsx = (text: string): string => codeOf(text, { jsx: true })

  it.each([
    "const café = 4; const half = café / 2; import('@a/core')\n",
    "const 名前 = 4; const half = 名前 / 2 / n; import('@a/core')\n",
    "const 𝑥 = 4; const half = 𝑥 / 2 / n; import('@a/core')\n",
    "const a\\u0062 = 4; const half = a\\u0062 / 2 / n; import('@a/core')\n",
    "const \\u{1D465}a = 4; const half = \\u{1D465}a / 2 / n; import('@a/core')\n",
    "const a\\u200Cb = 4; const half = a\\u200Cb / 2 / n; import('@a/core')\n",
    "let count = 4; const half = ñu++ / 2; import('@a/core')\n",
    "const half = ü! / 2; import('@a/core')\n"
  ])('end a value, so a / after them divides: %j', text => {
    expect(codeOf(text)).toBe(text)
    expect(codeOf(text, { specifiersOnly: true })).toContain("import('@a/core')")
  })

  it('include ZWNJ and ZWJ inside a name', () => {
    const text = "const a\u200Cb = 4; const half = a\u200Cb / 2 / n; import('@a/core')\n"

    expect(codeOf(text)).toBe(text)
  })

  it.each([
    "const view = <Äb>require('x')</Äb>\n",
    "const view = <Ü.Öl>require('x')</Ü.Öl>\n",
    "const view = <名前 label='x'>require('x')</名前>\n",
    "const view = <𝑋>require('x')</𝑋>\n"
  ])('start a JSX element name: %j', text => {
    const code = jsx(text)

    expect(code).not.toContain("require('x')")
    expect(code).toHaveLength(text.length)
  })

  it.each([
    "export const id = <Ü,>(v: Ü) => v\nexport const load = () => import('@a/core')\n",
    "export const id = <名前 extends unknown>(v: 名前) => v\nexport const load = () => import('@a/core')\n",
    "export const id = <const Ü,>(v: Ü) => v\nexport const load = () => import('@a/core')\n",
    "export const all = identity<<Ü>(x: Ü) => Ü>(x => x)\nexport const load = () => import('@a/core')\n",
    "export const v = <Wä<Ö> label='x' />\nexport const load = () => import('@a/core')\n"
  ])('name type parameters and type arguments: %j', text => {
    expect(jsx(text)).toContain("export const load = () => import('@a/core')")
  })

  it('end a keyword only where the name ends, as extendsÜ is a name', () => {
    expect(jsx("const view = <T extendsÜ>require('x')</T>\n")).not.toContain("require('x')")
  })

  it.each(['é', 'é/', '𝑥/', '\\u0061/', '\\u{1D465}/', '<Ü', '<Ü,>', 'a\\u'])('are read in linear time: %j', unit => {
    const text = unit.repeat(200_000)
    const started = performance.now()

    expect(codeOf(text, { jsx: true })).toHaveLength(text.length)
    expect(performance.now() - started).toBeLessThan(2000)
  })
})

describe('annotations of binding patterns and other bindings in a .tsx file', () => {
  const jsx = (text: string): string => codeOf(text, { jsx: true })
  const after = "export const load = () => import('@a/core')\n"

  it.each([
    'export const {id}: {id: <T>(value: T) => T} = {id: x => x};\n',
    'const [first]: [<T>(value: T) => T] = [x => x]\n',
    'let {a: {b}}: {a: {b: <T>(v: T) => T}} = value\n',
    'const use = ({id}: {id: <T>(v: T) => T}) => id\n',
    'function use([id]: [<T>(v: T) => T]) {}\n',
    'function use(a: number, {b}: {b: <T>(v: T) => T}) {}\n',
    'function use(...rest: Array<<T>(v: T) => T>) {}\n',
    'function use(...[a]: [<T>(v: T) => T]) {}\n',
    'try { run() } catch (error: <T>(v: T) => T) {}\n',
    'await using handle: <T>(v: T) => T = open()\n',
    'using handle: <T>(v: T) => T = open()\n',
    'declare const id: <T>(v: T) => T\n',
    'let id!: <T>(v: T) => T\n',
    'class Store {\n  accessor id: <T>(v: T) => T = x => x\n}\n',
    'abstract class Store {\n  abstract id: <T>(v: T) => T\n  readonly other: <T>(v: T) => T\n  override third!: <T>(v: T) => T\n  declare fourth: <T>(v: T) => T\n}\n',
    'class Store {\n  constructor(private readonly id: <T>(v: T) => T, public other: <T>(v: T) => T) {}\n}\n'
  ])('have a type, not JSX, and code after them stays: %j', head => {
    const code = jsx(`${head}${after}`)

    expect(code).toContain(after)
    expect(code).toMatch(/<T>\((?:v|value): T\) => T/)
  })

  it.each([
    "const view = {a} ? b : <X>require('x')</X>\n",
    "let x = {a}\nconst view = x ? {a} : <X>require('x')</X>\n",
    "const view = ready ? [a] : <X>require('x')</X>\n",
    "const view = f({a: <X>require('x')</X>})\n",
    "const view = f(ready ? {a} : <X>require('x')</X>)\n",
    "const view = ready ? f([a]) : <X>require('x')</X>\n",
    "const view = f(ready ? a.b : <X>require('x')</X>)\n",
    "const view = f(...items, ready ? a : <X>require('x')</X>)\n"
  ])('leave JSX after an object literal or an array in an expression alone: %j', text => {
    expect(jsx(text)).not.toContain("require('x')")
  })

  it.each(['const{', 'const[', '({', '(...[', 'let a!:', '...', 'f({a},', 'using a:<'])(
    'are read in linear time: %j',
    unit => {
      const text = unit.repeat(200_000)
      const started = performance.now()

      expect(codeOf(text, { jsx: true })).toHaveLength(text.length)
      expect(performance.now() - started).toBeLessThan(2000)
    }
  )
})

describe('types after as and satisfies in a .tsx file', () => {
  const jsx = (text: string): string => codeOf(text, { jsx: true })
  const after = "export const load = () => import('@a/core')\n"

  it.each([
    'export const factories = {} as { create: <T>(value: T) => T }; ',
    'export const factories = {} satisfies { create: <T>(value: T) => T }\n',
    'export const id = x as <T>(value: T) => T\n',
    'export const all = list as Array<<T>(value: T) => T>\n',
    'export const pick = x as T extends string ? <U>(u: U) => U : never\n',
    'export const both = (x as { a: <T>() => T }).a\n',
    'export const twice = x as unknown as <T>(v: T) => T\n',
    'export const fixed = [1, 2] as const\n'
  ])('read the type, not JSX, and code after it stays: %j', head => {
    const code = jsx(`${head}${after}`)

    expect(code).toContain(after)
  })

  it.each([
    "const view = (x as Foo) && <X>require('x')</X>\n",
    "const view = x as Foo && <X>require('x')</X>\n",
    "const a = x as Foo; const view = <X>require('x')</X>\n",
    "const list = [x as Foo, <X>require('x')</X>]\n",
    "const view = ready ? x as Foo : <X>require('x')</X>\n",
    "const view = x as boolean ? <X>require('x')</X> : null\n",
    "const a = x as Foo\nconst view = <X>require('x')</X>\n",
    "const view = x satisfies Foo || <X>require('x')</X>\n"
  ])('end where the expression goes on, so JSX after them is read: %j', text => {
    expect(jsx(text)).not.toContain("require('x')")
  })

  it.each([
    "const as = 1; const view = as ? <X>require('x')</X> : null\n",
    "const view = x.as ? <X>require('x')</X> : null\n",
    "const options = { as: <X>require('x')</X> }\n",
    "import { a as b } from 'b'; const view = <X>require('x')</X>\n",
    "export * as ns from 'ns'; const view = <X>require('x')</X>\n"
  ])('leave as as a name or a property alone: %j', text => {
    expect(jsx(text)).not.toContain("require('x')")
  })

  it.each([
    'export const id = <T,>(value: T): <U>(u: U) => U => u => u\n',
    'export const id = <T extends object>(value: T): Array<<U>(u: U) => U> => []\n',
    'class Store implements Maker<<T>(v: T) => T> {}\n',
    'type Keys = keyof { a: <T>() => T }\n',
    'type Unwrap<T> = T extends Array<infer U> ? <V>(v: V) => U : never\n',
    'export const made = make<<T>(v: T) => T>()\n',
    'abstract class Store {\n  abstract make(): <T>(v: T) => T\n}\n',
    'interface Map {\n  [key: string]: <T>(v: T) => T\n}\n'
  ])('read other type positions as types: %j', head => {
    expect(jsx(`${head}${after}`)).toContain(after)
  })

  it.each(['x as<', 'x satisfies{a:<', '<T,>(x:T):<', 'x as T;', '(x as T)&&<'])(
    'are read in linear time: %j',
    unit => {
      const text = unit.repeat(200_000)
      const started = performance.now()

      expect(codeOf(text, { jsx: true })).toHaveLength(text.length)
      expect(performance.now() - started).toBeLessThan(2000)
    }
  )
})

describe('later declarators of a declaration in a .tsx file', () => {
  const jsx = (text: string): string => codeOf(text, { jsx: true })
  const after = "export const load = () => import('@a/core')\n"

  it.each([
    'export const a = 1, factory: <T>(value: T) => T = value => value; ',
    'let a = f(x, y), b: <T>(v: T) => T = g\n',
    'const a = { x: 1, y: 2 }, b: <T>(v: T) => T = g\n',
    'const a = [1, 2], {b}: {b: <T>(v: T) => T} = g\n',
    'const a = (x, y) => x, [b]: [<T>(v: T) => T] = g\n',
    'var a = 1,\n  b: <T>(v: T) => T = g\n',
    'const a = 1\n  , b: <T>(v: T) => T = g\n',
    'let a = 1, b!: <T>(v: T) => T\n',
    'declare const a: X, b: <T>() => T;\n',
    'await using a = open(), b: <T>(v: T) => T = open()\n',
    'for (let a = 0, b: <T>() => T = f; a < 1; a++) {}\n',
    'function f() {\n  const a = 1, b: <T>(v: T) => T = g\n}\n'
  ])('take an annotation, not JSX, and code after them stays: %j', head => {
    expect(jsx(`${head}${after}`)).toContain(after)
  })

  it.each([
    "const a = 1, b = <X>require('x')</X>;\n",
    "const a = 1\nconst view = f(a, b ? c : <X>require('x')</X>)\n",
    "const a = 1\nfoo(b, c ? d : <X>require('x')</X>)\n",
    "const a = { b, c: <X>require('x')</X> }\n",
    "const a = f(b, c ? d : <X>require('x')</X>)\n",
    "const a = [b, c ? d : <X>require('x')</X>]\n",
    "const a = 1; x = y, c ? d : <X>require('x')</X>\n",
    "function f() { const a = 1 }\nx = y, c ? d : <X>require('x')</X>\n",
    "for (const a of list) { x = y, c ? d : <X>require('x')</X> }\n"
  ])('leave JSX in an initializer or after the declaration alone: %j', text => {
    expect(jsx(text)).not.toContain("require('x')")
  })

  it.each(['const a=1,b:<', 'const a=1,', 'const a=(1,', 'const a=1\n,b:<', 'let a,b!:<'])(
    'are read in linear time: %j',
    unit => {
      const text = unit.repeat(200_000)
      const started = performance.now()

      expect(codeOf(text, { jsx: true })).toHaveLength(text.length)
      expect(performance.now() - started).toBeLessThan(2000)
    }
  )
})

describe('every member name in a .tsx file', () => {
  const jsx = (text: string): string => codeOf(text, { jsx: true })
  const after = "export const load = () => import('@a/core')\n"

  it.each([
    "export interface Factory { 'create': <T>(value: T) => T }; ",
    'interface Factory { "create": <T>(value: T) => T }\n',
    "interface Factory { 'create'?: <T>(value: T) => T }\n",
    "interface Factory { 'create'<T>(value: T): <U>(u: U) => U }\n",
    // cspell:disable-next-line -- a non-English member name
    'interface Factory { créer: <T>(v: T) => T; 名前?: <T>(v: T) => T }\n',
    'interface Factory { get: <T>(v: T) => T; set: <T>(v: T) => T; type: <T>(v: T) => T }\n',
    'interface Factory { as: <T>(v: T) => T; readonly: <T>(v: T) => T; declare: <T>(v: T) => T }\n',
    'interface Factory { static: <T>(v: T) => T; abstract: <T>(v: T) => T; override: <T>(v: T) => T }\n',
    'interface Factory { accessor: <T>(v: T) => T; in: <T>(v: T) => T; out: <T>(v: T) => T }\n',
    'interface Factory { default: <T>(v: T) => T; new: <T>(v: T) => T }\n',
    'interface Numbers { 0x1: <T>(v: T) => T; 1_000: <T>(v: T) => T; 1e3: <T>(v: T) => T; .5: <T>(v: T) => T }\n',
    'interface Keys { [key]: <T>(v: T) => T; [Symbol.iterator](): <T>(v: T) => T }\n',
    'interface Keys { [k: string]: <T>(v: T) => T; [key]?: <T>(v: T) => T }\n',
    'class Store { #make: <T>(v: T) => T = x => x; #run(): <T>(v: T) => T { return x => x } }\n',
    "class Store { readonly 'a': <T>(v: T) => T; static [k]: <T>(v: T) => T }\n",
    "class Store { get 'x'(): <T>(v: T) => T { return f } set [k](v: <T>(u: T) => T) {} }\n",
    "class Store { 'm'<T>(x: T): <U>(u: U) => U { return u => u } }\n",
    'let all: { -readonly [K in keyof T]-?: <U>() => U }\n',
    'let all: { +readonly [K in keyof T]+?: <U>() => U }\n',
    "let options: { 'a': <T>(v: T) => T, [k: string]: <T>(v: T) => T }\n"
  ])('take an annotation, an optional `?:` or a method signature: %j', head => {
    expect(jsx(`${head}${after}`)).toContain(after)
  })

  it.each([
    "const methods = { 'm'<T>(x: T) { return x }, [k]<T>() {} }\n",
    'const methods = { 0<T>(x: T) { return x }, #x: 1 }\n',
    "class Store { 'm'<T>() {} [k]<T>() {} }\n"
  ])('read type parameters after a method name in an object literal or a class: %j', head => {
    expect(jsx(`${head}${after}`)).toContain(after)
  })

  it.each([
    "const options = { 'a': <X>require('x')</X> }\n",
    'const options = { "a": <X>require(\'x\')</X> }\n',
    "const options = { [k]: <X>require('x')</X> }\n",
    "const options = { 0: <X>require('x')</X>, in: <X>require('x')</X> }\n",
    "class View { 'a' = <X>require('x')</X> }\n",
    "class View { 'a': View = <X>require('x')</X> }\n",
    "class View { [k] = ready ? null : <X>require('x')</X> }\n",
    "class View { render() { return { 'a': <X>require('x')</X> } } }\n"
  ])('leave JSX in an object literal value or a class field initializer alone: %j', text => {
    expect(jsx(text)).not.toContain("require('x')")
  })

  it.each(["interface A{'a':<", 'interface A{[k]:<', 'interface A{in?:<', "{'a':<", 'class A{#a(', "class A{'m'<"])(
    'are read in linear time: %j',
    unit => {
      const text = unit.repeat(200_000)
      const started = performance.now()

      expect(codeOf(text, { jsx: true })).toHaveLength(text.length)
      expect(performance.now() - started).toBeLessThan(2000)
    }
  )
})
