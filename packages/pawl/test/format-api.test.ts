import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { formatFile, formatFiles } from '../src/index.ts'
import { planInit } from '../src/setup/init.ts'
import { applyPlan } from '../src/setup/plan.ts'
import { link, project, write } from './helpers.ts'

const initialized = async (files: Record<string, string | object> = {}): Promise<string> => {
  const root = project({ 'package.json': { name: 'fixture', private: true, type: 'module' }, ...files })

  link(root)
  applyPlan(await planInit({ root, install: false, editor: false }))

  return root
}

describe('formatFile and formatFiles, with the real Biome', { timeout: 60_000 }, () => {
  it("format text with the project's style, by each file's language", async () => {
    const root = await initialized({ 'pawl.config.json': { style: { quotes: 'double', semicolons: true } } })

    expect(await formatFile('src/gen.ts', "export const a = {b:'c'}", { root })).toBe('export const a = { b: "c" };\n')
    // An absolute path finds its project by itself.
    expect(await formatFile(join(root, 'data/gen.json'), '{"a":[1,2,\n3]}')).toBe('{ "a": [1, 2, 3] }\n')
  })

  it('give many files back in order, with the files Biome does not format as they are', async () => {
    const root = await initialized()
    const files = [
      { path: 'a.ts', content: 'const a  =  1;' },
      { path: 'notes.md', content: '#  Title' },
      { path: 'Sources/App.swift', content: 'let a  =  1' },
      { path: 'b.css', content: 'a{color:red}' },
      ...Array.from({ length: 12 }, (_, index) => ({ path: `gen/${index}.js`, content: `export const n=${index}` }))
    ]
    const formatted = await formatFiles(files, { root, concurrency: 3 })

    expect(formatted.map(file => file.path)).toEqual(files.map(file => file.path))
    expect(formatted.slice(0, 4).map(file => file.content)).toEqual([
      'const a = 1\n',
      '#  Title',
      'let a  =  1',
      'a {\n  color: red;\n}\n'
    ])
    expect(formatted.at(-1)?.content).toBe('export const n = 11\n')
    expect(await formatFiles([])).toEqual([])
  })

  it('format each file with its own project when no root is given, keeping the order', async () => {
    const single = await initialized({ 'pawl.config.json': { style: { quotes: 'single' } } })
    const double = await initialized({ 'pawl.config.json': { style: { quotes: 'double' } } })
    const formatted = await formatFiles([
      { path: join(single, 'a.ts'), content: 'export const a = "x"' },
      { path: join(double, 'b.ts'), content: "export const b = 'x'" },
      { path: join(single, 'c.ts'), content: 'export const c = "x"' }
    ])

    expect(formatted.map(file => file.content)).toEqual([
      "export const a = 'x'\n",
      'export const b = "x"\n',
      "export const c = 'x'\n"
    ])
  })

  it("format HTML where biome.json switches Biome's HTML formatter on, and leave it as it is elsewhere", async () => {
    const markup = '<div   ><p>x</p></div>\n'
    const standard = await initialized()

    // Biome ships its HTML formatter off, and pawl's standard keeps it so.
    expect(await formatFile('page.html', markup, { root: standard })).toBe(markup)

    const enabled = await initialized()
    const config = JSON.parse(readFileSync(join(enabled, 'biome.json'), 'utf8')) as Record<string, unknown>

    write(enabled, { 'biome.json': { ...config, html: { formatter: { enabled: true } } } })

    expect(await formatFile('page.html', markup, { root: enabled })).toBe('<div><p>x</p></div>\n')
    // An extension Biome does not read still comes back as it is, without running Biome.
    expect(await formatFile('page.xhtml', markup, { root: enabled })).toBe(markup)
  })

  it('still reject a script whose formatter the project switched off', async () => {
    const root = await initialized()
    const config = JSON.parse(readFileSync(join(root, 'biome.json'), 'utf8')) as Record<string, unknown>

    write(root, { 'biome.json': { ...config, formatter: { enabled: false } } })

    await expect(formatFile('a.ts', 'const a  =  1', { root })).rejects.toThrow(/^Biome could not format a\.ts:/)
  })

  it('reject with the path of a file that does not parse', async () => {
    const root = await initialized()

    await expect(
      formatFiles(
        [
          { path: 'ok.ts', content: 'export const a = 1' },
          { path: 'src/broken.ts', content: 'export const = 1' }
        ],
        { root }
      )
    ).rejects.toThrow(/^Biome could not format src\/broken\.ts:/)
  })
})
