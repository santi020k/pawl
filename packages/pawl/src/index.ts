/**
 * @santi020k/pawl
 *
 * Fast guardrails for AI-written code. One standard, compiled for Biome and ESLint.
 *
 * This entry is the API that semantic versioning covers: what config files, policy packages and
 * tools that run pawl use. Everything else the CLI is built from is in `@santi020k/pawl/internal`,
 * which any release may change. See https://pawl.santi020k.com/reference/versioning/.
 */

export type { RuleDef, RuleTag, Technology } from './catalog/rules.ts'
export { canonicalName, findRule, GATED_TAGS, getRule, RULES } from './catalog/rules.ts'
export type { CheckOptions, CheckProgress } from './check/check.ts'
export { check } from './check/check.ts'
export { formatJson } from './check/output.ts'
export type { CheckReport, CheckReportRead, ReadCheckReportOptions } from './check/report-contract.ts'
export { CHECK_REPORT_VERSION, readCheckReport } from './check/report-contract.ts'
export type { CheckResult } from './check/result.ts'
export { EXIT_FINDINGS, EXIT_OK, EXIT_SETUP, exitCode } from './check/result.ts'
export type { FormatFileInput, FormatFileOptions } from './engines/biome/format.ts'
export { formatFile, formatFiles } from './engines/biome/format.ts'
export type {
  EslintIntegrationOptions,
  EslintOptions,
  EslintPlan,
  EslintPlanOptions,
  FlatConfig,
  PackageScope
} from './engines/eslint/plan.ts'
export { eslint, eslintPlan, eslintPlanFor } from './engines/eslint/plan.ts'
export type { RuleContext } from './policy/levels.ts'
export { effectiveRules } from './policy/levels.ts'
export { loadPolicy, resolvePolicy } from './policy/load.ts'
export type { PolicyLayer } from './policy/merge.ts'
export { defaultPolicy, definePolicy, mergeLayers } from './policy/merge.ts'
export type {
  Detectable,
  EngineChoice,
  EngineName,
  Finding,
  FormatterChoice,
  FormatterName,
  Framework,
  GlobalAccess,
  GlobalsInput,
  Language,
  LanguageEngine,
  LanguagesInput,
  LanguageTools,
  Level,
  LockViolation,
  Override,
  OverrideInput,
  Policy,
  PolicyInput,
  Runtime,
  SetupIssue,
  StyleOptions,
  TestRunner
} from './types.ts'
export { VERSION } from './version.ts'
