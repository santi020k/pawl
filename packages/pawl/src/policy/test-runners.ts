import { testRunnerForRule } from '../catalog/test-runners.ts'
import { type Policy } from '../types.ts'

/** Undefined keeps existing enforcement. A named runner is limited to its explicitly declared files. */
export const testRunnerFiles = (
  policy: Pick<Policy, 'testRunners'>,
  rule: string,
  sharedAssertions = false
): string[] | undefined => {
  const runner = testRunnerForRule(rule)

  if (!runner) return undefined

  if (sharedAssertions && (runner === 'vitest' || runner === 'jest')) {
    const files = [...(policy.testRunners.vitest ?? []), ...(policy.testRunners.jest ?? [])]

    return files.length > 0 ? [...new Set(files)] : undefined
  }

  return policy.testRunners[runner]
}

/**
 * The files a runner's rules leave alone because another runner owns them. Vitest's and Jest's
 * rules would flag a node:test suite, for importing `node:test` and for asserting with `assert`.
 *
 * The order of precedence:
 * 1. A runner the policy's `testRunners` names gets exactly its files, and nothing is taken away.
 * 2. Otherwise its rules run everywhere but in the node:test files: `testRunners.node` when the
 *    policy names it, else the test files detection found importing `node:test`.
 */
export const testRunnerExclusions = (
  policy: Pick<Policy, 'testRunners'>,
  rule: string,
  nodeTests: readonly string[] = []
): string[] => {
  const runner = testRunnerForRule(rule)

  if ((runner !== 'vitest' && runner !== 'jest') || policy.testRunners[runner]) return []

  return [...(policy.testRunners.node ?? nodeTests)]
}
