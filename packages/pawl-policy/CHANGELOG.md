# @santi020k/pawl-policy

## 1.2.0

### Patch Changes

- Updated dependency: @santi020k/pawl-eslint@1.2.0

- Updated dependency: @santi020k/pawl@1.2.0

## 1.1.0

### Minor Changes

- The policy depends on `@santi020k/pawl-eslint`, the ESLint toolkit, so ESLint and the plugins of the packs for the common stacks come with it. A project installs `@santi020k/pawl` and `@santi020k/pawl-policy`, and adds no ESLint plugin by hand. A project that runs Biome alone installs the toolkit too, without running it.

- `import/no-unresolved` is off. TypeScript and the bundler already refuse an import that does not resolve, and they know the virtual modules, such as `astro:content`, and the path aliases that the rule reports by mistake. Repos that turned it off themselves can remove that override.

### Patch Changes

- Name `@santi020k/pawl` as a peer dependency from the policy's own version up, within the major, so the package manager reports a pawl older than the policy. Install the two together. The policy's rules are unchanged.
- Updated dependencies [`2e5fa2f`, `b983aee`, `2de6623`]:
  - @santi020k/pawl@1.1.0

## 1.0.0

### Major Changes

- Adopt the 1.x compatibility policy for the CLI, public API, policy files, baseline and machine-readable reports. New catalog rules start off in both ordinary and strict mode during 1.x. The internal entry point can change in any release.

  The root entry adds the `PolicyLayer` and `CheckProgress` types. ESLint integrations can use `EslintIntegrationOptions` for all shared options, including plugin roots and explicit plugins. These additions preserve existing calls. The JSON report reader now rejects a non-boolean `testsUncounted` field as malformed. Valid reports remain compatible.

  Projects using a 0.x caret range must update their dependency range to take 1.0. Upgrade Pawl and its shared policy together. Projects upgrading from before 0.9 should review the change to strict mode and warning-budget precedence in the upgrade guide.

## 0.9.0

No changes in this release.

## 0.8.0

No changes in this release.

## 0.7.0

No changes in this release.

## 0.6.0

No changes in this release.

## 0.5.0

No changes in this release.

## 0.4.0

No changes in this release.

## 0.3.0

No changes in this release.

## 0.2.0

### Minor Changes

- [#8](https://github.com/santi020k/pawl/pull/8) [`3e131e1`](https://github.com/santi020k/pawl/commit/3e131e1e277bef680e40ad57f594ba3dad857741) Thanks [@santi020k](https://github.com/santi020k)! - The policy now fails on any new warning (`maxWarnings: 0`), lets files under `scripts/` and `bin/` use the console, and leaves `func-style` off.

## 0.1.0

### Minor Changes

- First release: pawl's default standard with `strict` on, more correctness rules as errors, and the rules that matter most locked.
