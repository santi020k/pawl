---
"@santi020k/pawl": patch
---

ESLint runs that need type information are sturdier on large repos.

- ESLint starts with a larger heap: `--max-old-space-size` set to half the machine's memory, from 2 GiB up to 16 GiB, unless `NODE_OPTIONS` already sets it. When it still runs out of memory, the setup problem says so and what to do, instead of "terminated by SIGABRT".
- A setup problem for an ESLint that could not lint shows the first lines of what it printed and a few stack frames, and counts the lines it cut, instead of the whole stack trace.
- The `typescript` pack turns off `@typescript-eslint/no-unsafe-class-instance-assignment`, which typescript-eslint 8.73.0 added to `strictTypeChecked` and which can overflow the stack and stop ESLint. A policy can turn it back on; `pawl doctor` then warns while the installed typescript-eslint has the problem. When ESLint crashes with "Maximum call stack size exceeded", the setup problem names the rule.
- In a workspace, when ESLint runs rules that need type information and a package other packages depend on has not built the declaration files its `types`, `typings` or `exports` name, ESLint does not run. `check` reports one `workspace-unbuilt` setup problem that lists the packages and files to build, and exits with 2, rather than thousands of `no-unsafe-*` findings. `pawl doctor` reports it too. Under `--scope root` it only stops ESLint when a root file imports one of those packages, so a root check can still run before the build.
- Config files at the root that no tsconfig includes, such as `vitest.config.ts` or `playwright.config.mts`, go to typescript-eslint's default project (`allowDefaultProject`), up to its limit of 8 files, so they parse and keep the rules that need types. Past the limit they are linted without those rules. `pawl doctor` lists them.
- The check that no real folder is named like a processor's virtual files, such as `component.vue/`, no longer walks the folders pawl skips: those the defaults, the root `.gitignore` or the policy's `ignore` leave out. A repo with tens of thousands of ignored folders, such as build output or agent worktrees, no longer fails with "Cannot verify processor output scopes within the directory scan limit". A `!` pattern that can bring files back from an ignored folder keeps it in the walk, and the limit still applies to the folders that are walked.

Migration: remove a `NODE_OPTIONS=--max-old-space-size` workaround if half the machine's memory is enough, and a typescript-eslint pin to 8.72.1 that only avoided the stack overflow. Build workspace packages before `pawl check` where it now reports `workspace-unbuilt`.
