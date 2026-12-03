---

title: Troubleshooting
description: "Fix common pawl setup problems: what pawl doctor checks, what each exit code means, missing engines, failures only in CI, packs that do not run, and more."
head: [{ tag: title, content: "Troubleshooting: pawl doctor and exit codes | pawl" }]
---

Start with `pawl doctor`. Most problems below show up there first.

## pawl doctor

```sh
pawl doctor
```

It prints the setup, one line per part:

| Line       | What it shows                                                                         |
| ---------- | ------------------------------------------------------------------------------------- |
| `Project`  | What pawl detected about the repo                                                     |
| `Runtime`  | Where pawl thinks the code runs, which sets the globals the linters know              |
| `Policy`   | The config file and what it extends, or the default standard; `strict` if set         |
| `Lint`     | The linter, and whether ESLint runs next to it for the packs                          |
| `Format`   | Biome or Prettier                                                                     |
| `Node`     | The Node version running pawl                                                         |
| `Biome`    | The installed version or `not installed`, and whether `biome.json` matches the policy |
| `Oxlint`   | When Oxlint lints: the installed version, and the state of `.oxlintrc.json`           |
| `Prettier` | When Prettier formats: the installed version, and the state of its config             |
| `ESLint`   | When ESLint runs: the installed version                                               |
| `Packs`    | The active packs, and the ones that fit the project but are not installed             |
| `Suggest`  | Packs the repo's files call for, such as `markdown` or `yaml`, that are not on        |
| `Guards`   | The guards that are on                                                                |
| `Baseline` | How many findings the baseline allows, or that there is none                          |

In a terminal the doctor puts these lines under Project, Tools, and Ratchet and guards, with a mark for each: a tick when it is fine, a warning when it is worth a look, and a cross when it is broken. In a pipe or under a coding agent it prints them as plain lines, as above.

Then it lists each problem, or `No problems found.` A problem is:

- a tool that is in use but not installed, pawl itself included;
- a Node older than pawl's `engines.node`, a Biome other than the exact version pawl pins, or an ESLint, Oxlint, `oxlint-tsgolint`, Prettier or pack plugin outside the range pawl declares for it. `pawl upgrade` installs the versions pawl takes;
- a Biome, Oxlint or Prettier config that is missing, out of date, or, for Biome, does not extend the pawl standard;
- a layer that tried to loosen a locked rule;
- a `.pawl/baseline.json` that cannot be read;
- a rule or pack ESLint cannot enforce, with the plugin it needs, or the reason an installed plugin failed to load. One plugin is named once, with the first of the rules that wait on it; `--format json` lists them all;
- workspace packages whose types are not built yet, when ESLint, or Oxlint with `oxlint-tsgolint`, runs rules that need type information.

Some lines are warnings, not problems: they show up as `Coverage` lines and do not change the exit code. Those are root config files that no tsconfig includes, such as `vitest.config.ts`; packs the policy names that do not run because ESLint does not; a rule the policy turns on that can crash ESLint in the installed version of its plugin; and a config file a pawl update made stale, [`config-outdated`](#a-config-file-is-outdated).

`pawl doctor` exits with 0 when there are no problems and 2 when there are. `pawl doctor --format json` prints the same report as one JSON document, for CI; `init --workflow` uploads it as an artifact.

## Exit codes

| Command        | 0                                                    | 1                                                           | 2                                                                                       |
| -------------- | ---------------------------------------------------- | ----------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `check`, `fix` | No new errors. Warnings alone pass, up to the limit. | At least one new error, or more new warnings than the limit | Part of the check did not run, or, with `--ci`, any setup problem but `config-outdated` |
| `baseline`     | Baseline written                                     |                                                             | Part of the check did not run; the baseline is left as it was                           |
| `init`, `add`  | Done, a dry run, or you said no                      |                                                             | The install failed, or `init` could not record the baseline                             |
| `upgrade`      | Done, or a dry run                                   |                                                             | The install failed                                                                      |
| `migrate`      | As `init`                                            |                                                             | As `init`                                                                               |
| `explain`      | The rule was found                                   | Pawl has no rule of that name                               |                                                                                         |
| `doctor`       | No problems                                          |                                                             | At least one problem                                                                    |
| Any            |                                                      |                                                             | An unknown command, option or option value, or any other error                          |

`--ci` is on automatically when the `CI` environment variable is set, as CI services set it; an empty value, `0` and `false` mean it is not.

## Common problems

### An engine is not installed

```txt
setup  This project is set up to run ESLint, but ESLint is not installed.
       Add eslint to devDependencies.
```

The policy, or the files in the repo, call for a tool that is not in `node_modules`. Install it with your package manager. The check exits with 2, because part of it did not run. See [Install](/guide/install/) for the packages and versions.

For Biome, install the exact version pawl pins. `pawl doctor` prints it.

The same goes for `oxlint-tsgolint`, which runs Oxlint's rules that need type information:

```txt
setup  This project depends on oxlint-tsgolint, but it is not installed, so Oxlint cannot run the rules that need type information.
       Install the dependencies.
```

`pawl init` adds it to TypeScript projects on Oxlint, and `.oxlintrc.json` asks for the type-aware rules from then on. Run the install. To lint without those rules, remove the package from `package.json` and run `pawl sync`.

### Pawl itself is not installed

```txt
setup  biome.json extends @santi020k/pawl/biome, but @santi020k/pawl is not installed in this project, so Biome cannot load the standard.
       Add @santi020k/pawl to devDependencies and install.
```

The project's `biome.json` loads the standard from the package, so pawl has to be in the project's own `node_modules`. Running it through `npx` alone is not enough, and neither is a fresh clone before its first install. Install the dependencies, or add the package.

### A tool for Rust, Swift or Kotlin is not installed

```txt
setup  Rust is in the policy, but cargo is not installed.
       Install Rust with rustup, then run "rustup component add clippy rustfmt".
```

The policy names the language in `languages`, so pawl runs its tools, and they are not on the `PATH`. They are not npm packages, so pawl does not install them: follow the line under the problem, or take the language out of `languages`. In CI, install them in the job before `pawl check`. `pawl baseline` records nothing until they run, so the baseline cannot lose what it allowed. See [Rust, Swift and Kotlin](/guide/languages/#installing-the-tools).

### The check did not complete

```txt
The check did not complete. Fix the setup problem above and run it again.
```

An engine could not run, an engine is missing, the Biome or Oxlint config file is missing, workspace packages ESLint needs the types of are not built, or the baseline cannot be read. Pawl never reports success when part of the check did not run. Fix the `setup` line above it; `--verbose` shows the engine commands that ran.

### ESLint ran out of memory

```txt
eslint could not run: ESLint ran out of memory with a 8192 MiB heap.
```

Rules that need type information keep a TypeScript program of the whole project in memory, and a large monorepo needs more than Node's default heap. Pawl starts ESLint with `--max-old-space-size` set to half the memory it can use, from 2 GiB up to 16 GiB but never more than three quarters of that memory, unless `NODE_OPTIONS` already sets it or that size would be no larger than Node's own default heap. In a container, the memory it can use is the container's limit, as `process.constrainedMemory()` reports it, not the host's. If that is still not enough, set it yourself, such as `NODE_OPTIONS=--max-old-space-size=12288 pawl check`, or check one part of the repo at a time: `pawl check packages/web`. A process the system stops without a word, such as by the Linux out-of-memory killer, is reported as one that may have run out of memory.

When ESLint fails another way, pawl shows the first lines of what it printed and a few stack frames, and says how many lines it cut. Run the `eslint` command that `--verbose` prints to see all of it.

### ESLint fails with "Maximum call stack size exceeded"

typescript-eslint 8.73.0 added `@typescript-eslint/no-unsafe-class-instance-assignment` to `strictTypeChecked`, and on some code it recurses until the stack overflows, which stops the whole ESLint run. The `typescript` pack turns it off. If your policy turns it back on, `pawl doctor` warns on a `Coverage` line while the installed typescript-eslint has the problem, without failing; turn the rule off again or pin typescript-eslint to 8.72.1. For a crash in another rule, the setup problem names the rule.

### Workspace packages are not built

```txt
ESLint did not run: its type-aware rules need the types of workspace packages that are not built yet, ...
```

A package's `types`, `typings` or the `types` entries of its `exports` point at declaration files its build writes, such as `dist/index.d.ts`. Until they exist, rules that need type information read everything imported from the package as `any`, and report thousands of `no-unsafe-*` findings that are not real. So when ESLint runs such rules and a workspace package another package depends on is missing them, ESLint does not run: the check reports one setup problem that lists the packages and the missing files, and exits with 2. Biome and pawl's own checks still run. Oxlint with `oxlint-tsgolint` stops the same way, since its type-aware rules read types too. Build those packages, then check again. In CI, build before `pawl check`, as a Turborepo `dependsOn: ["^build"]` does.

A whole-repo check always stops. A narrowed check, such as `--scope root`, `--changed`, `--since`, named files or the Git hook, only stops when a file it checks reaches an unbuilt package: imports an entry point of it that resolves to nothing, imports a workspace package whose built declaration, or the source a project reference reads in its place, imports one that does, imports an installed package whose declarations do, or imports a relative module, a tsconfig `paths` alias or a `#` subpath import that does, followed from file to file. The other files of an imported package do not count. Past 2,000 files or 20 MiB read, a narrowed check stops, and so it does for a bare package name it cannot place when it applies TypeScript's rules itself. A module a tool provides, such as `astro:content`, `virtual:pwa-register` or `$app/stores`, never stops it.

Whether a package needs a build is decided per imported entry point. Pawl finds every import of it, `name` or `name/subpath`, including `import()`, `require()` and `/// <reference types>`, in the files the engine's type-aware rules lint, and in the JavaScript and TypeScript files they import by relative path: TypeScript files for ESLint, and JavaScript files too for Oxlint, whose `oxlint-tsgolint` type-checks both. Neither reads types in the scripts of `.astro`, `.vue` or `.svelte` components, so their imports do not count. Comments, and template literals other than the specifier of an `import()` or `require()`, are not imports. An import counts in a file whose package declares the package, in the package itself, and wherever Node finds it, as after npm or Yarn hoist it to the root. It resolves each one as the importing file sees it: under the tsconfig that owns the file, which is the referenced project that includes it when the nearest `tsconfig.json` is a solution config such as `{ "files": [], "references": [...] }`, with every file that tsconfig extends, and in the mode TypeScript uses for that import (ESM matches `import` conditions, CommonJS `require`; an `import()` is ESM, and a `resolution-mode` attribute sets its own). A tsconfig that sets neither `module` nor `moduleResolution` resolves as the project's TypeScript does by default: as a bundler from TypeScript 6 on. The package needs a build when one of those imports finds no source or declaration file, or only JavaScript for an entry that declares types. As TypeScript does, pawl tries each condition and array entry of an `exports` entry in turn, so a `source` condition after a missing `types` target still finds the source, and it reads `typesVersions` for a package without `exports`. A subpath exported as `null`, and a built package an install has not linked yet, are not something a build fixes, so they do not count either. Imports that are not type entry points never count: stylesheets, JSON, images, `.astro` components and anything else whose `exports` target is not a script, and bundler queries such as `?url`. Nor does a package in a project the importing tsconfig references: the TypeScript language service and `oxlint-tsgolint` read its source in place of its declarations. Pawl asks the project's own TypeScript when it has an API pawl can call; TypeScript 7 has none, so there pawl applies the same rules itself. A whole-repo check reads every script in the repo for these imports, up to 20,000 files or 200 MiB; past that, every subpath the package exports by name that leads to a script must resolve for each package that declares it. The setup problem lists the imports that fail and the type files that are missing, including the declaration next to `main` for a package that declares no types.

### A root config file is not in any tsconfig

typescript-eslint cannot parse a file that no tsconfig includes, such as a `vitest.config.ts` or `playwright.config.ts` at the root. Pawl gives the root's `*.config.ts`, `*.config.mts` and `*.config.cts` files that the root `tsconfig.json` and the projects it references leave out to typescript-eslint's default project (`allowDefaultProject`), so they keep the rules that need type information. Files the policy ignores are left out and take none of its places. The default project is slower and takes at most 8 files; past that, the rest are linted without those rules. So is a config file pawl cannot place: in a program too large to follow all its imports, it cannot tell whether a tsconfig takes the file in, and typescript-eslint refuses a default-project file a tsconfig also has. `pawl doctor` lists them as `Coverage` lines. To lint them with your own settings, add them to a tsconfig, such as a `tsconfig.node.json` the root `tsconfig.json` references.

### Prettier cannot parse a file

```txt
src/a.ts:1  prettier:parse  SyntaxError: Expression expected. (1:12)
```

When Prettier is the formatter and a file has a syntax error, the file is a finding with the line and column Prettier names, and the check goes on with the other files. Pawl cannot fix it: correct the syntax. Run `pawl explain prettier:parse` for the rule. A broken Prettier config file, an unknown option or a missing plugin is a different case: it stops the check as a setup problem, with what Prettier said.

### A fix left a file unparsable

```txt
src/a.js:1  pawl/fix-rolled-back  A fix left this file unparsable (Expected a semicolon ... at line 5), so pawl put it back as it was. Only Biome's findings for it are listed; run "pawl check" again for the other engines'. Apply the remaining fixes by hand.
```

An engine's safe fix broke the file, so `pawl fix` put back the text it had before the fix. The other files keep their fixes. Fix the findings listed for the file by hand. Biome's fix for `style/noNegationElse` did this to an `if (!a) b()` / `else c()` without braces or semicolons, so the standard no longer applies that fix, nor the one for `complexity/noUselessUndefined`, which breaks TypeScript's `noImplicitReturns`. If you see this for another rule, report it to the engine, and turn the rule off for the file in an [override](/reference/config/#overrides) meanwhile.

Pawl keeps a byte-for-byte copy of at most 64 MiB of files before a fix. In a larger repo, a file past that which a fix breaks is not put back: its `pawl/fix-rolled-back` error says so. Review what the fix changed with `git diff -- "<file>"` and correct it by hand, or run `pawl fix` on fewer files at once. Restoring the file from git, as with `git restore`, also discards your own uncommitted changes to it, and does not work for a file git does not track.

Putting a file back is best-effort. Before each write, pawl checks that the file still holds what pawl last saw or wrote. If an editor or another tool changed it meanwhile, pawl leaves it as it is and says so in a `pawl/fix-rolled-back` error. The check and the write are two steps, so a change in between can still be lost. Pawl puts back the whole file, so the fixes of other engines to it in the same run go back too: run `pawl fix` again after correcting the file. If `pawl fix` is stopped while it guards a fix, some files can keep the fix and others the text from before it. The next run starts from what is on disk, so review the files with `git diff` first.

### Biome cannot parse an Astro file

```txt
src/pages/guide.astro:2  biome:parse  unterminated template literal Line 4 is "---" inside a template literal. Biome ends Astro frontmatter at the first line that is "---", even inside a template literal. Move the text with that line into a .ts module and import it.
```

Biome ends an Astro file's frontmatter at the first line that is exactly `---`, even when that line is inside a template literal, a string or a comment, such as a Markdown snippet with its own frontmatter. Astro reads the file, but Biome sees a script cut in half. Move the text into a `.ts` module and import it into the page. `pawl doctor` names every Astro file with such a line.

### Biome's accessibility rules misread custom elements

Biome's HTML rules `noInteractiveElementToNoninteractiveRole`, `useSemanticElements` and `useAriaPropsSupportedByRole` read a custom element, such as `<lumen-tabs>`, as an interactive native element, and cannot see the role or ARIA states it sets for itself at runtime. The JSX versions of these rules skip custom elements; the HTML ones have no option for it (Biome 2.6.8). `pawl doctor` notes the HTML files that use custom elements. Where the rules report what the elements' own roles make right, turn them off for those files:

```ts title="pawl.config.ts"
export default definePolicy({
  overrides: [
    {
      files: ['src/templates/**/*.html'],
      rules: {
        'biome:a11y/noInteractiveElementToNoninteractiveRole': 'off',
        'biome:a11y/useSemanticElements': 'off',
        'biome:a11y/useAriaPropsSupportedByRole': 'off'
      }
    }
  ]
})
```

Keep the `files` narrow: the rules still catch real mistakes on native elements.

### The baseline cannot be read

```txt
setup  .pawl/baseline.json cannot be read: it is not valid JSON, or not a baseline this version of pawl knows.
       Resolve the merge conflict in it, or run "pawl baseline" to record the findings again.
```

Most often two branches changed the file and git left conflict markers in it. Resolve the conflict, or run `pawl baseline` on the merged code and review what it records. Nothing is checked until the file can be read: without it, every finding the baseline allows would fail as new.

### It passes locally but fails in CI

In CI, `--ci` is on, and any setup problem fails the run with 2, not only the ones that stop an engine. The one exception is [`config-outdated`](#a-config-file-is-outdated), which stays a warning. The usual cause is drift: someone edited `biome.json`, `.oxlintrc.json` or the Prettier config by hand, or changed the policy without running `pawl sync`.

```sh
pawl sync
```

Commit what it writes. In a monorepo, a package that starts using a new technology also needs `pawl sync`; see [Monorepos](/guide/monorepos/).

### A config file is outdated

```txt wrap
setup  .oxlintrc.json is as pawl 0.8.0 wrote it, and pawl 0.9.0 writes it differently.
       Run "pawl sync" and commit the result.
```

The setup code is `config-outdated`. A pawl update writes the file differently, and nothing else changed since `pawl sync` last wrote it: not the file, not the policy, not what pawl found in the project. The check runs with the file as it is and passes, in CI too; the message is a warning. Run `pawl sync` to bring the file up to date, and commit what it writes, `.pawl/generated.json` included. A file missing for the same reason, such as one of pawl's own rules for Biome that only the new release writes, is reported the same way.

Pawl tells this case from drift by `.pawl/generated.json`, which `pawl sync` and `pawl init` write: the pawl that wrote each config file, a hash of it, and a fingerprint of the policy and the project it was written from. When the file was edited since, when the policy or the project changed in a way the file is written from, or when the record is missing, unreadable or was written by this same pawl, the file is out of date with the policy instead, as `biome-config-stale`, `oxlint-config-stale` or `prettier-config-stale`, and fails the check in CI. See [It passes locally but fails in CI](#it-passes-locally-but-fails-in-ci).

### ESLint cannot find a rule of the standard

ESLint stops with `Could not find "no-unassigned-vars" in plugin "@"`, or the same for `preserve-caught-error`. The installed ESLint is older than the rules of the standard, which ESLint added in 9.27 and 9.35. Pawl 0.6 takes ESLint 9.35.0 or later, and `typescript-eslint` 8.15.0 or later. `pawl doctor` names each tool below its floor; `pawl upgrade` installs newer ones.

### The baseline allows more than it does on the base branch

```txt wrap
.pawl/baseline.json:1:1  error  pawl    pawl/no-baseline-growth
  The baseline allows more than it does on origin/main: src/a.ts: 2 more no-console findings. Fix the findings instead of recording them. If a person decided to accept them, add "Pawl-Baseline: accept" to a commit message on this branch.
```

A check with `--since` compares `.pawl/baseline.json` with the one where the branch left the base, and the branch's baseline allows more. Fix the findings and record the baseline again. If a person decided to accept them, add a `Pawl-Baseline: accept` trailer to a commit on the branch. See [A baseline that allows more](/guide/ratchet/#a-baseline-that-allows-more).

### The CI log starts with annotations

In a GitHub Actions job, `pawl check` and `pawl fix` use `--format github` when no format is given: annotations in a folded group, then the plain report. A step that reads what pawl prints should name the format it reads, or set `PAWL_FORMAT=pretty`. See [Findings on the pull request](/guide/ci/#findings-on-the-pull-request).

### biome.json does not extend the pawl standard

Biome is running with its own settings. Add `@santi020k/pawl/biome` to `extends` in `biome.json`, or run `pawl sync`.

### A disable comment fails the check

A file that gains `biome-ignore`, `eslint-disable`, `oxlint-disable`, `@ts-ignore`, `@ts-expect-error` or `@ts-nocheck` fails with `pawl/no-new-disable`. Fix the code instead. Existing comments are part of the [baseline](/guide/ratchet/), so only new ones fail.

### Old findings fail the check

With no baseline, every finding counts. The output says so:

```txt
No baseline yet. Run "pawl baseline" to accept existing findings and fail only on new ones.
```

Run `pawl baseline` and commit `.pawl/baseline.json`.

When a file goes over its count for a rule, every finding of that rule in the file is shown, because counts are per file and rule. Fix the new one, and the rest are allowed again. See [The ratchet](/guide/ratchet/#why-per-file-and-rule).

### A locked rule cannot be loosened

```txt
setup  "no-console" is locked at "error" by the policy this repo extends. pawl.config.ts tried to set it to "off".
       Remove the "no-console" override from pawl.config.ts.
```

The policy this repo extends locks the rule. The stricter level is kept. Remove the override. See [A shared policy](/guide/policy/#a-shared-policy).

### A pack does not run

A pack needs ESLint and its plugin. When the policy names packs and ESLint does not run, the check warns with `packs-inactive`, `pawl sync` notes it, and `pawl doctor` lists the packs on a `Packs` line and the reason on a `Coverage` line, without failing. ESLint does not run when the policy sets `engine: 'biome'`, which means Biome only, or when the repo has no flat ESLint config. Remove `engine` and keep an `eslint.config.js` to run the packs next to Biome, run `pawl add` with the packs to write the config, or remove the packs. The warning does not change the exit code, except with `--ci`, which fails on any setup drift.

`pawl doctor` lists packs that fit the project but are not installed, with the `pawl add` command for them, and rules that are wanted but cannot run, with the package each needs. A rule the installed plugin does not have is left out, so an older plugin does not break the run.

### Guards with Oxlint

With Oxlint as the only linter, the guards' code patterns do not run; only their import restrictions do. `pawl doctor` says so on the `Guards` line. Run ESLint next to Oxlint, or lint with Biome. See [Guards](/guide/guards/).

### A tool version pawl does not work with

```txt
Problem: @biomejs/biome 2.5.0 is not a version pawl works with (2.6.8). Install @biomejs/biome@2.6.8.
```

Pawl reads Biome's JSON report, which Biome may change between releases, so it works with one exact Biome. For ESLint, Oxlint, Prettier and the pack plugins it declares a range. Run `pawl upgrade` to install the versions pawl takes and sync the config, or install the version the message names yourself.

### A policy option pawl does not know

```txt
pawl: pawl.config.json has an option pawl does not know: ignores. The options are: extends, engine, ...
```

Pawl refuses unknown keys in every policy layer, so a typo does not pass in silence. Fix the name; [Configuration](/reference/config/) lists every option.

### A policy value pawl cannot use

```txt
pawl: pawl.config.json has a value pawl cannot use: "rules.no-console" is "warning". It must be "off", "warn" or "error".
```

Pawl checks the values of every policy layer against its schema, and the names under `packs` against the packs it has. The message names the place and what it takes. With `$schema` in a `pawl.config.json`, an editor shows the same problem while you type.

### Files git ignores are checked, or files you want are skipped

Pawl skips what the root `.gitignore` lists, and a default list of build output, lockfiles, AI tool folders and generated code. Set `gitignore: false` or `defaultIgnores: false` in the policy to check them, then run `pawl sync`. Oxlint reads the `.gitignore` by itself, whatever the policy says. See [What pawl skips](/guide/policy/#what-pawl-skips).

In a policy, `[` and `]` in a pattern are the characters themselves, so `ignore: ['src/app/[slug]']` skips that route folder and nothing else.

### A global such as `Bun` or `HTMLRewriter` is undeclared

Pawl gives the linters the globals of the runtimes it detects. Name them in the policy when it guesses wrong, for example `runtime: ['node', 'bun']`, then run `pawl sync`. `pawl doctor` shows the runtimes on the `Runtime` line.

A global no runtime defines, such as `figma` in a Figma plugin, goes in [`globals`](/reference/config/#globals), for the whole repo or in an override for some files. Do not turn `no-undef` off for it.

### pawl explain does not know a rule

`pawl explain` covers the rules in the pawl catalog, pawl's Docker and Markdown checks, the guards, and the other names pawl gives a finding, such as `pawl/sort-package-json` and `eslint:parse`. A name with an engine's prefix, such as `biome:style/noDefaultExport` or `oxlint:unicorn/no-null`, is one of that engine's own rules: `pawl explain` says so and links to its page where it can. For a name it does not know at all it exits with 1.
