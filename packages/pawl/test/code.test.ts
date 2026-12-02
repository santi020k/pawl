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

  it('are blanked in linear time, whatever the input', () => {
    for (const unit of ['/', '`', '/*', "'", '\\', '//\n', '/[', '`${', '${`', '`${{', '`${(`', '}`']) {
      const text = unit.repeat(200_000)
      const started = performance.now()

      expect(codeOf(text)).toHaveLength(text.length)
      expect(performance.now() - started).toBeLessThan(2000)
    }
  })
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

  it('are no other strings', () => {
    expect(kept('const fixture = "import { x } from \'@a/core\'"\n')).not.toContain('@a/core')
    expect(kept("const label = 'from'\nconst other = '@a/core'\n")).not.toContain('@a/core')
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
})
