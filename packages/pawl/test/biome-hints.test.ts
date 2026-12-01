import { describe, expect, it } from 'vitest'
import { check } from '../src/check/check.ts'
import { earlyFrontmatterEnd } from '../src/engines/biome/astro.ts'
import { hasCustomElement } from '../src/engines/biome/hints.ts'
import { doctor } from '../src/report/doctor.ts'
import { planInit } from '../src/setup/init.ts'
import { applyPlan } from '../src/setup/plan.ts'
import { link, project } from './helpers.ts'

/** Frontmatter with a Markdown snippet: its own `---` lines sit inside a template literal. */
const SNIPPET = '---\nconst snippet = `\n---\ntitle: Hello\n---\n`\n---\n<pre>{snippet}</pre>\n'

/** A template literal's `${`, written `#{` in the fixtures below so they read as plain strings. */
const expressions = (text: string): string => text.replaceAll('#{', String.fromCharCode(36, 123))

const initialized = async (files: Record<string, string | object>): Promise<string> => {
  const root = project({ 'package.json': { name: 'fixture', private: true, type: 'module' }, ...files })

  link(root)
  applyPlan(await planInit({ root, install: false, editor: false }))

  return root
}

describe('earlyFrontmatterEnd', () => {
  it('finds a fence line inside a template literal, a string or a block comment', () => {
    expect(earlyFrontmatterEnd(SNIPPET)).toEqual({ line: 3, inside: 'template literal' })
    expect(earlyFrontmatterEnd(expressions('\n\n---\nconst a = `#{b}\n---  \n`\n---\n'))).toEqual({
      line: 5,
      inside: 'template literal'
    })
    expect(earlyFrontmatterEnd(expressions('---\nconst a = `#{f({ x: 1 })\n---\n}`\n---\n'))).toEqual({
      line: 3,
      inside: 'template literal'
    })
    expect(earlyFrontmatterEnd("---\nconst a = 'one\\\n---\n'\n---\n")).toEqual({ line: 3, inside: 'string' })
    expect(earlyFrontmatterEnd('---\n/* note\n---\n*/\n---\n')).toEqual({ line: 3, inside: 'comment' })
  })

  it('is quiet for frontmatter Biome reads whole, and for a file without frontmatter', () => {
    for (const fine of [
      '---\nconst a = `one`\nconst b = "---"\n// ---\n---\n<p>{a}</p>\n---\n',
      '---\nconst a = `\n--- not a fence\n----\n  ---\n`\n---\n',
      '---\nconst s = /`/.source\nconst t = 4 / 2 / 1\n---\n<p />\n',
      expressions('---\nconst a = `#{`inner`}`\n---\n'),
      '<p>no frontmatter</p>\n---\n',
      'text first\n---\nconst a = `\n---\n`\n---\n',
      '---\nconst open = `never closed\n',
      ''
    ]) {
      expect(earlyFrontmatterEnd(fine)).toBeUndefined()
    }
  })

  it('reads a very long file in one pass', () => {
    const long = `---\nconst a = \`${expressions('#{').repeat(50_000)}${'x'.repeat(200_000)}\n---\n`

    const started = performance.now()

    expect(earlyFrontmatterEnd(long)).toEqual({ line: 3, inside: 'template literal' })
    expect(earlyFrontmatterEnd(`---\n${'`a` + '.repeat(100_000)}1\n---\n`)).toBeUndefined()
    expect(performance.now() - started).toBeLessThan(2000)
  })
})

describe('hasCustomElement', () => {
  it('finds a tag with a hyphen, and nothing else', () => {
    expect(hasCustomElement('<main><lumen-tabs role="tablist"></lumen-tabs></main>')).toBe(true)
    expect(hasCustomElement('<my-element>')).toBe(true)
    expect(hasCustomElement('<div data-x="a-b"><span>a-b</span></div><!-- x-y --> a < b-c')).toBe(false)
    expect(hasCustomElement(`${'<'.repeat(100_000)}div`)).toBe(false)
  })
})

describe('Astro frontmatter Biome cannot parse', { timeout: 60_000 }, () => {
  it('is explained in the parse error the check reports', async () => {
    const root = await initialized({
      'src/page.astro': SNIPPET,
      'src/fine.astro': '---\nconst a = 1\n---\n<p>{a}</p>\n'
    })
    const parse = (await check({ root })).findings.filter(finding => finding.engineRule === 'parse')

    expect(parse.length).toBeGreaterThan(0)
    expect(parse.every(finding => finding.file === 'src/page.astro')).toBe(true)
    expect(parse[0]?.message).toMatch(
      /Line 3 is "---" inside a template literal\. Biome ends Astro frontmatter .* Move the text with that line into a \.ts module and import it\./
    )
  })

  it('is a problem the doctor names, with the way around it', async () => {
    const root = await initialized({ 'src/page.astro': SNIPPET, 'src/fine.astro': '---\nconst a = 1\n---\n' })

    expect((await doctor(root)).problems).toEqual([
      expect.stringMatching(
        /^Biome cannot parse src\/page\.astro \(line 3\): a line that is "---" inside the frontmatter ends it early\. .*import it\.$/
      )
    ])
  })
})

describe('custom elements in HTML', { timeout: 60_000 }, () => {
  const html = '<!doctype html>\n<html lang="en"><body><lumen-list role="list"></lumen-list></body></html>\n'
  const OFF = {
    'biome:a11y/noInteractiveElementToNoninteractiveRole': 'off',
    'biome:a11y/useSemanticElements': 'off',
    'biome:a11y/useAriaPropsSupportedByRole': 'off'
  }

  it('are misread by Biome, which the doctor notes until an override turns the rules off', async () => {
    const root = await initialized({ 'templates/list.html': html, 'templates/plain.html': '<p>plain</p>\n' })
    const findings = (await check({ root })).findings.map(finding => finding.engineRule)

    // Biome 2.6.8 has no option for this; the note is how pawl helps.
    expect(findings).toContain('a11y/noInteractiveElementToNoninteractiveRole')

    const before = await doctor(root)

    expect(before.limitations).toContainEqual(
      expect.stringMatching(/^templates\/list\.html uses custom elements, which Biome's HTML rules .* biome: names\.$/)
    )
    expect(before.problems).toEqual([])

    const covered = await initialized({
      'templates/list.html': html,
      'pawl.config.json': { overrides: [{ files: ['templates/**/*.html'], rules: OFF }] }
    })

    expect((await doctor(covered)).limitations.join('\n')).not.toContain('custom elements')
    expect((await check({ root: covered })).findings.map(finding => finding.file)).not.toContain('templates/list.html')
  })
})
