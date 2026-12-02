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
