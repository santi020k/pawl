// The project's Biome is not the version pawl pins here: formatting still works, with one warning.
import { describe, expect, it, vi } from 'vitest'
import { BIOME_VERSION } from '../src/engines/biome/config.ts'
import { formatFile } from '../src/engines/biome/format.ts'
import { project } from './helpers.ts'

vi.mock('../src/engines/biome/run.ts', async importOriginal => ({
  ...(await importOriginal<typeof import('../src/engines/biome/run.ts')>()),
  biomeVersion: () => '2.0.0'
}))

describe('formatFile with another Biome version', () => {
  it('warns once per project, and formats', async () => {
    const root = project({ 'package.json': { name: 'fixture', private: true } })
    const warnings: Error[] = []
    const listener = (warning: Error): void => {
      warnings.push(warning)
    }

    process.on('warning', listener)

    try {
      expect(await formatFile('a.json', '{"a":1}', { root })).toBe('{ "a": 1 }\n')
      expect(await formatFile('b.json', '{"b":2}', { root })).toBe('{ "b": 2 }\n')
      await new Promise(resolvePromise => setImmediate(resolvePromise))
    } finally {
      process.off('warning', listener)
    }

    expect(warnings.map(warning => warning.message)).toEqual([
      `${root} has @biomejs/biome 2.0.0, but pawl works with ${BIOME_VERSION}, so formatted output may not pass "pawl check". Run "pawl upgrade".`
    ])
  })
})
