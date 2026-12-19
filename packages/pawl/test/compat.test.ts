import { describe, expect, it } from 'vitest'
import { PACKS } from '../src/catalog/packs.ts'
import { rangeFor } from '../src/setup/install.ts'
import { installedVersion, satisfies } from '../src/utils/semver.ts'
import { PEER_RANGES } from '../src/version.ts'
import { project } from './helpers.ts'

describe('satisfies', () => {
  it('reads the ranges peer dependencies and engines use', () => {
    const cases: [string, string, boolean][] = [
      ['2.6.8', '2.6.8', true],
      ['2.6.9', '2.6.8', false],
      ['22.18.0', '>=22.18.0', true],
      ['22.17.1', '>=22.18.0', false],
      ['24.0.0', '>=22.18.0', true],
      ['9.22.0', '>=9.22.0', true],
      ['3.4.1', '^3.0.0', true],
      ['4.0.0', '^3.0.0', false],
      ['0.2.9', '^0.2.3', true],
      ['0.3.0', '^0.2.3', false],
      ['0.0.4', '^0.0.3', false],
      ['1.2.9', '~1.2.3', true],
      ['1.3.0', '~1.2.3', false],
      ['5.0.0', '*', true],
      ['8.1.0', '8.x', true],
      ['9.0.0', '8.x', false],
      ['1.5.0', '>=1.0.0 <2.0.0', true],
      ['2.0.0', '>=1.0.0 <2.0.0', false],
      ['10.1.0', '^9.0.0 || ^10.0.0', true],
      ['1.5.0', '1.0.0 - 2.0.0', true],
      ['3.0.0-beta.1', '^2.0.0', false],
      ['2.1.0-rc.1', '>=2.0.0', true],
      ['not-a-version', '*', false],
      ['1.0.0', 'latest', false]
    ]

    for (const [version, range, expected] of cases)
      expect(satisfies(version, range), `${version} in ${range}`).toBe(expected)
  })
})

describe('installedVersion', () => {
  it('finds the nearest node_modules that has the package, without loading it', () => {
    const root = project({
      'node_modules/eslint/package.json': { name: 'eslint', version: '10.1.0' },
      'packages/app/package.json': { name: 'app' }
    })

    expect(installedVersion(`${root}/packages/app`, 'eslint')).toBe('10.1.0')
    expect(installedVersion(root, 'prettier')).toBeUndefined()
  })
})

describe('the plugin ranges', () => {
  it('give every pack a real floor, and leave the plugins out of the peers', () => {
    for (const pack of PACKS) {
      if (pack.plugin === 'eslint') continue

      // A plugin comes from the project or the ESLint toolkit; a peer would make package managers install it.
      expect(PEER_RANGES[pack.plugin], pack.plugin).toBeUndefined()
      expect(pack.range, pack.plugin).not.toBe('*')
      expect(pack.range, pack.plugin).toMatch(/^>=\d+\.\d+\.\d+$/)
    }
  })

  it('write a range into package.json whose lowest version pawl works with', () => {
    // What `add` and `init` write with --no-install, for the package manager to resolve later.
    for (const name of [...PACKS.map(pack => pack.plugin).filter(plugin => plugin !== 'eslint'), 'typescript-eslint']) {
      const written = rangeFor(name)
      const lowest = /^\^(\d+\.\d+\.\d+)$/.exec(written)?.[1]

      const range = PACKS.find(pack => pack.plugin === name)?.range ?? '>=8.15.0'

      expect(lowest, `${name} ${written}`).toBeDefined()
      expect(satisfies(lowest ?? '', range), `${name} ${written}`).toBe(true)
    }
  })
})
