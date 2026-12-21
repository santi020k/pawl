/** Plugin versions with a known problem that stops ESLint, for the doctor to warn about. */
import { toolkitDir } from '../../project/toolkit.ts'
import { installedVersion, satisfies } from '../../utils/semver.ts'

/** A rule that crashes ESLint in some versions of its plugin. */
interface CrashingRule {
  rule: string
  /** The package that ships the rule. */
  packageName: string
  /** The versions that have the problem. */
  range: string
  /** The last version without it, to pin to. */
  safe: string
}

/**
 * typescript-eslint 8.73.0 added no-unsafe-class-instance-assignment to strictTypeChecked, and it
 * overflows the stack on some code, which stops ESLint for the whole run. No release fixes it yet,
 * so the range is open: narrow it when one does. The typescript pack turns the rule off.
 */
export const CRASHING_RULES: readonly CrashingRule[] = [
  {
    rule: '@typescript-eslint/no-unsafe-class-instance-assignment',
    packageName: 'typescript-eslint',
    range: '>=8.73.0',
    safe: '8.72.1'
  }
]

/**
 * A warning for each rule the ESLint config turns on that crashes in the installed version of its
 * plugin. `enforced` is every rule name the config switches on.
 */
export const crashingRuleWarnings = (root: string, enforced: ReadonlySet<string>): string[] =>
  CRASHING_RULES.flatMap(({ rule, packageName, range, safe }) => {
    if (!enforced.has(rule)) return []

    const installed = installedVersion(root, packageName, toolkitDir(root))

    if (installed === undefined || !satisfies(installed, range)) return []

    return [
      `${rule} is on, and in ${packageName} ${installed} it can overflow the stack and stop ESLint. If ESLint fails with "Maximum call stack size exceeded", turn the rule off in the policy or pin ${packageName} to ${safe}.`
    ]
  })
