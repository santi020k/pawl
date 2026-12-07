# Pawl rollout findings and improvement backlog

<!-- cspell:words Coolstead -->

Evidence collected on 2026-11-23 while adopting Pawl in Quality, Coolstead,
Astro Doctor and a Website migration pilot. This is the consolidated working
backlog; it does not claim that adoption or deployment across all projects is
complete. Checked items describe fixes shipped in Pawl 0.4.0. Unchecked items
are proposals requiring implementation and verification.

## Policy and implementation requirements

- Extend `@santi020k/pawl-policy`; the qualified consumer versions are Pawl
  0.4.0, policy 0.4.0 and Biome 2.6.8. Earlier pilot observations below explicitly
  identify 0.3.0 when applicable.
- Preserve locked rule floors, framework checks, type checking and native
  toolchains. Do not obtain a passing check by adding a baseline, weakening
  rules, widening ignores or introducing unsafe TypeScript types.
- Keep existing Santiago-owned shared ESLint configuration where it supplies
  semantic checks that the chosen engine cannot replace.
- Preserve customized configuration and file scope. Unsupported composition
  must stop before writing, with an actionable setup error.
- Keep Pawl deterministic and free of runtime dependencies. Resolve optional
  engines and plugins through public project exports.
- Require real-engine behavior tests, including invalid source, before claiming
  equivalent enforcement. A clean setup report or generated configuration alone
  is insufficient.

Priority: P1 protects enforcement and migration correctness; P2 improves adoption
and performance; P3 improves diagnostics and maintenance. Suggested order is
P1 items first, then P2 items with measured consumer benefit.

## P1: shared policy and ESLint integration

- [ ] **Support migration when an extended policy already has overrides.**
  Reproduce with scoped ESLint rules and `@santi020k/pawl-policy`, which contains
  a script-scoped `no-console` override. Migration currently refuses this
  composition deliberately. Define parent/source precedence, option inheritance
  and locked rule floors before lifting the refusal. Acceptance: compare actual
  resolved ESLint configurations and Biome behavior for existing and newly
  created files, overlapping scopes and script exceptions. Unsupported cases
  must leave all source, backup and report files unchanged. Current safe path:
  explicit reviewed policy composition while retaining existing ESLint checks.

- [ ] **Make shared-config plugin resolution usable through public helpers.**
  Astro Doctor required `eslintPlan` with `pluginRoots` to resolve plugins
  supplied by Santiago-owned shared configs; `eslintPlanFor` and `eslint()` do
  not expose the same control. Design a consistent public integration path.
  Acceptance: a consumer using only public exports resolves the required plugins
  without private imports, duplicated plugin installation or copied internals;
  missing implementations still produce blocking setup errors.

- [ ] **Verify rule implementations when supporting plugin aliases.**
  The Astro Doctor plan reported `eslint-plugin-import` missing despite an
  existing `import-x` namespace. Plugin presence alone was insufficient: three
  intended import rules were absent. The consumer bridge validates actual rule
  implementations and supplies its TypeScript resolver. Acceptance: every
  requested rule is implemented or explicitly rejected; real invalid imports
  fail, and valid TypeScript paths resolve. Do not silently treat plugin names
  as interchangeable.

- [ ] **Apply locked rules to framework files without breaking processors.**
  Astro Doctor found that generic planner blocks omitted physical `.astro`
  files, while generic typed TypeScript blocks also matched deliberately
  untyped processor output such as `.astro/1_1.ts` and Markdown snippets.
  Loading policy from nested docs could also select a different policy context.
  Acceptance: physical TS, JS, CLI, configuration and Astro files retain locked
  floors; processor output receives appropriate non-type-aware rules without
  invalid parser programs. Local exceptions cannot replay locked keys. Test
  `calculateConfigForFile` and actual invalid source from root and nested
  directories, preserving the existing framework parser and host-specific
  virtual modules.

## P1: configuration ownership and repeatable fixes

- [ ] **Track generated override ownership safely.**
  Pawl 0.4.0 preserves unknown inline Biome override arrays and reports
  `biome-overrides-conflict` when generated scopes differ. Even an older
  generated array cannot currently be distinguished safely from user edits.
  Design verifiable ownership metadata and a reviewable reconciliation plan.
  Acceptance: unchanged generated scopes can update; edited or unknown scopes
  remain byte-identical until explicitly reconciled; backups are recoverable;
  repeated sync is stable. Never infer ownership from a similar array shape.

- [ ] **Detect competing formatter ownership before reporting fix success.**
  Astro Doctor observed Biome import organization and ESLint
  `simple-import-sort` rewriting each other's output. Adoption removed duplicate
  formatting rules while retaining semantic import checks. Acceptance: the
  planner reports incompatible owners, a supported configuration passes
  `fix -> check -> fix` with no second diff, and file-scoped Git hooks use the
  same owner as the full check. Do not remove semantic import rules as a shortcut.

- [ ] **Specify and test glob semantics at every engine boundary.**
  The 0.4.0 fixes showed that Node `matchesGlob` and Biome interpret escaped
  literal brackets differently. Preserve separate comparison and emitted-pattern
  representations. Acceptance: contract or property tests against real engines
  cover literal brackets, braces, globstar patterns, negation, later inclusion, nested
  ownership and unbracketed sibling negative controls. Keep projection work
  bounded for repeated wildcards.

## P2: strict adoption and framework coverage

- [ ] **Offer an explicit adoption flow without recording a baseline.**
  The published 0.3.0 pilot's `init` always recorded one. Quality instead used
  an explicit policy plus sync and fixed diagnostics. Verify the current init
  contract before implementation; add a documented strict path if still absent.
  Acceptance: automated adoption writes no baseline, existing findings remain
  blocking, locked rules stay enabled, and dry-run accurately describes writes.

- [ ] **Improve framework import coverage diagnostics.**
  Quality and Coolstead encountered valid `astro:content`, `astro:transitions`
  and `.astro` imports reported by Biome's unresolved-import rule. Current
  consumers retain Astro Check/build and narrowly scoped engine exceptions.
  Acceptance: recognize supported framework imports or report the exact coverage
  limitation and required framework validator; misspelled ordinary imports still
  fail. Keep virtual-module allowances limited to their owning host.

- [ ] **Handle scoped parser capability limits explicitly.**
  With Biome 2.6.8, `html.experimentalFullSupportEnabled` inside an override was
  accepted but did not diagnose the invalid Astro expression that the top-level
  option diagnosed. Pawl's own repository explicitly opted in at the root;
  that is not a general consumer migration. Acceptance: real-engine capability
  tests prevent a misleading scoped opt-in, customized child settings are backed
  up and preserved, and unsupported migration stays blocked until semantics can
  be maintained.

- [ ] **Scope test-runner rules to the actual runner.**
  Automatic Vitest detection affected `node:test` files using `assert`;
  conditional Playwright project selection also triggered disabled-test checks.
  Acceptance: mixed-runner fixtures receive appropriate assertion rules, valid
  project selection works, and genuinely disabled tests remain detectable.

## P2: faster checks with trustworthy reuse

- [ ] **Add safe, documented ESLint cache support.**
  Pawl 0.4.0 invokes ESLint without the cache flags used by Astro Doctor's former
  command. Define ownership, location and invalidation before enabling reuse.
  Acceptance: cold and warm runs agree; source, policy, config, plugin, resolver,
  lockfile and runtime changes invalidate affected results; interrupted or corrupt
  cache writes cannot produce success. Include processor and type-aware dependency
  changes. Never reuse a failed setup as a passing result.

- [ ] **Avoid duplicate root and package lint traversal.**
  Astro Doctor's adoption removed repeated checks while preserving semantic
  ESLint coverage and using Biome for formatting. Add a diagnostic or documented
  integration recipe that identifies overlapping task ownership. Acceptance:
  representative files are checked once per required engine, all intended files
  remain covered, and changed shared configuration broadens validation correctly.

- [ ] **Distinguish cached task inputs from uncached orchestration variables.**
  Quality and Coolstead needed exact-file exceptions where Turbo environment
  rules treated direct CI scripts as cached tasks. Acceptance: script reachability
  identifies cached consumers; actual output-affecting variables change task
  hashes, while GitHub orchestration and test-sandbox variables do not become
  unnecessary global cache inputs. Unknown reachability must be reported rather
  than assumed safe.

## P3: actionable boundaries and consumer contracts

- [ ] **Explain necessary ordering and CSS exceptions.**
  Serial browser interactions, output writers, provider polling and deployment
  pagination cannot safely become parallel merely to satisfy `no-await-in-loop`.
  Reduced-motion and generated-theme overrides can legitimately need
  `!important`. Improve guidance for narrow, documented exceptions with ordering
  or rendered-behavior tests; never automatically remove these safeguards.

- [ ] **Publish and test the machine-readable report contract.**
  Pawl 0.4.0 does not provide the proposed `PAWL_FORMAT=editor` integration.
  Quality's locally prepared 2.2 release instead uses a native `pawl-json` task
  parser with captured-report validation. Acceptance: versioned consumer tests
  cover valid reports, malformed output, setup failures and exit code 2;
  operational failures cannot become baseline findings or successful checks.
  Distinguish published interfaces from unreleased CLI experiments.

## Fixed in Pawl 0.4.0: retain regression coverage

- [x] Replace generated nested Biome configuration with root-scoped workspace
  overrides, preserving exact-root paths and generated-file exclusions.
- [x] Detect existing nested configurations, including ignored files that still
  govern visible source; stop before executing an unsafe check or fix.
- [x] Exclude nested workspace ownership from parent technology projections and
  preserve ordered negative patterns and later inclusion.
- [x] Escape literal bracket directories and account for Node/Biome comparison
  differences; do not expand exhausted directory-only patterns to descendants.
- [x] Keep untagged global engine rules out of technology-only projections so
  component template value imports survive fixes.
- [x] Preserve unknown inline override arrays instead of silently replacing them.
- [x] Reject scoped ESLint `linterOptions` that cannot be preserved, including
  `noInlineConfig`, before migration writes anything.

The release also patched the actual Undici consumer to 7.30.2 and tested valid
and tampered responses. A zero-advisory audit had not exposed the integrity
parsing defect; retain behavior-based security checks alongside registry audits.
Release reference: [Pawl PR 10](https://github.com/santi020k/pawl/pull/10).

## Measurements and verification boundaries

| Consumer | Observation | What it establishes |
| --- | --- | --- |
| Quality, exact registry 0.4.0 | Uncached Pawl task: 708 ms; whole command: 1.422 s. Reused task: 0 ms; whole command: 0.687 s. | Quality task-cache reuse, not an old/new linter speedup; there was no equivalent old shared JS policy gate. |
| Coolstead, five alternating warm runs | Direct Biome median: 0.3134 s; Pawl median: 0.4194 s. | Approximately 0.106 s wrapper overhead with the same generated configuration; no native lint speedup claim. |
| Astro Doctor | Local lint: 21.32 s before, 10.22 s after adoption. | Approximately 52% shorter observed runs after removing duplicate traversal; not a controlled cold-cache or hosted-CI benchmark, and coverage changed. |

Quality's registry validation included eight tools with no diagnostics and 68
browser tests passing with two conditional project skips. Coolstead passed its
seven-task gate and native tests; hardware qualification remains separate.
Astro Doctor passed its full pre-push gate, 25 CI tests including eight policy
regressions, packed installation and 13 production-doc browser tests. These are
local validation results, not proof that consumer releases have deployed.

For each improvement, record the exact versions, source revision, command,
runtime, cache state and representative fixture. Compare equivalent coverage
with repeated cold and warm measurements before making performance claims.

## Evidence provenance and completion checklist

This file consolidates the Quality pilot/registry report, scoped migration
reproduction, Coolstead 0.4 adoption report and Astro Doctor adoption report.
Their original local scratch files were `quality-pawl-findings.md`,
`pawl-migration-findings.md`, `coolstead-pawl04-findings.md` and
`astro-doctor-pawl-findings.md`. They are temporary evidence, not required inputs
to this backlog; reproductions and acceptance criteria are recorded above.

Before marking an improvement complete:

1. Add a minimal real-engine regression that fails before the fix.
2. Implement the smallest central fix and verify the affected consumer.
3. Preserve the strict shared policy and prove applicable locked-rule behavior.
4. Run focused checks, then `pnpm ok` before an authorized push or release.
5. Update documentation and add a Changeset for user-visible package changes.
6. Record release/integration evidence separately from local test success.
