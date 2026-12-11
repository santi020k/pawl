import type { Detection } from '../../project/detect.ts'
import type { OverrideInput } from '../../types.ts'

const TEST_GLOBALS = ['describe', 'it', 'beforeEach', 'afterEach']

/** Runner globals in the files where Jest and Cypress inject them. A workspace's
 * dependencies say nothing about its siblings or a nested package with its own runner. */
export const testEnvironments = (
  detection: Detection,
  packs: readonly string[],
  cypressAssertions: boolean
): OverrideInput[] => {
  const packages = { '': detection.rootDependencies, ...detection.workspace.dependencies }
  const overrides: OverrideInput[] = []
  for (const [dir, dependencies] of Object.entries(packages)) {
    const prefix = dir ? `${dir}/` : ''
    const scoped = (patterns: string[]): string[] => [
      ...patterns.map(pattern => (pattern.startsWith('!') ? `!${prefix}${pattern.slice(1)}` : prefix + pattern)),
      ...detection.workspace.packages
        .filter(child => child !== dir && child.startsWith(prefix))
        .map(child => `!${child}/**`)
    ]
    // Jest and Vitest both use .test and .spec. In mixed suites the project
    // chooses its runner scopes explicitly.
    if (
      packs.includes('jest') &&
      !dependencies.includes('vitest') &&
      dependencies.some(name => name === 'jest' || name === '@types/jest')
    )
      overrides.push({
        files: scoped([
          '**/*.{spec,test}.{js,jsx,ts,tsx,mjs,cjs,mts,cts}',
          '**/__tests__/**/*.{js,jsx,ts,tsx,mjs,cjs,mts,cts}',
          ...detection.nodeTests.filter(file => file.startsWith(prefix)).map(file => `!${file.slice(prefix.length)}`)
        ]),
        globals: [
          ...TEST_GLOBALS,
          'test',
          'jest',
          'expect',
          'beforeAll',
          'afterAll',
          'fit',
          'xit',
          'xdescribe',
          'xtest'
        ]
      })
    if (packs.includes('cypress') && dependencies.includes('cypress'))
      overrides.push({
        files: scoped(['**/*.cy.{js,jsx,ts,tsx,mjs,cjs,mts,cts}', '**/cypress/**/*.{js,jsx,ts,tsx,mjs,cjs,mts,cts}']),
        globals: [...TEST_GLOBALS, 'cy', 'Cypress', 'expect', 'assert', 'before', 'after', 'context', 'specify'],
        ...(cypressAssertions ? { rules: { 'vitest/expect-expect': 'off' } } : {})
      })
  }
  return overrides
}
