import { readFileSync } from 'node:fs'
import { PACKS, TOOLKIT_BRINGS } from '@santi020k/pawl/internal'
import { parser } from 'typescript-eslint'
import { describe, expect, it } from 'vitest'

import { packages } from '../index.js'

const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
  dependencies: Record<string, string>
}

/** The lowest version a caret or `>=` range allows. */
const floor = (range: string): number[] => (/(\d+)\.(\d+)\.(\d+)/.exec(range)?.slice(1) ?? ['0', '0', '0']).map(Number)

const atLeast = (version: number[], minimum: number[]): boolean => {
  for (const [index, part] of version.entries()) {
    const other = minimum[index] ?? 0

    if (part !== other) return part > other
  }

  return true
}

describe('@santi020k/pawl-eslint', () => {
  it('parses typed code with the compiler API installed by the toolkit', () => {
    const { ast } = parser.parseForESLint('const count: number = 1')

    expect(ast).toMatchObject({ body: [{ type: 'VariableDeclaration' }] })
  })

  it('brings what pawl expects it to, so init can name it instead of each plugin', () => {
    expect(packages).toEqual(Object.keys(manifest.dependencies))
    expect([...packages].sort()).toEqual([...TOOLKIT_BRINGS].sort())
  })

  it('brings each pack plugin at a version the pack was written for', () => {
    const outside = PACKS.filter(pack => pack.plugin in manifest.dependencies).flatMap(pack =>
      atLeast(floor(manifest.dependencies[pack.plugin] ?? ''), floor(pack.range))
        ? []
        : [`${pack.plugin} ${manifest.dependencies[pack.plugin]} < ${pack.range}`]
    )

    expect(outside).toEqual([])
  })

  it('brings the plugins of the packs a stack switches on by itself', () => {
    const stacks = ['typescript', 'astro', 'vue', 'svelte', 'solid', 'lit', 'next', 'angular', 'vitest', 'playwright']
    const missing = stacks.filter(name => {
      const pack = PACKS.find(candidate => candidate.name === name)

      return !pack || !(pack.plugin in manifest.dependencies)
    })

    expect(missing).toEqual([])
  })
})
