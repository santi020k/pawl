---
'@santi020k/pawl': major
'@santi020k/pawl-policy': major
---

Adopt the 1.x compatibility policy for the CLI, public API, policy files, baseline and machine-readable reports. New catalog rules start off in both ordinary and strict mode during 1.x. The internal entry point can change in any release.

The root entry adds the `PolicyLayer` and `CheckProgress` types. ESLint integrations can use `EslintIntegrationOptions` for all shared options, including plugin roots and explicit plugins. These additions preserve existing calls. The JSON report reader now rejects a non-boolean `testsUncounted` field as malformed. Valid reports remain compatible.

Projects using a 0.x caret range must update their dependency range to take 1.0. Upgrade Pawl and its shared policy together. Projects upgrading from before 0.9 should review the change to strict mode and warning-budget precedence in the upgrade guide.
