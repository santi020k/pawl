---

title: Monorepos
description: "One pawl run from the root covers pnpm, npm and yarn workspaces, Turborepo and Nx. Each package gets only the rules for the technologies it uses."
head: [{ tag: title, content: "Monorepos: workspaces, Turborepo and Nx | pawl" }]
---

Pawl detects pnpm, npm, yarn and Bun workspaces, Turborepo and Nx. It runs once from the root and covers every package, whatever each one is built with. Started in a package's folder, `pawl check`, `pawl fix` and `pawl baseline` run from the root all the same, and take the files you name from the folder you are in: `pawl check .` checks that package only.

The packages come from the `packages` list of `pnpm-workspace.yaml` and from `workspaces` in the root `package.json`. A pattern may name a folder, use `*` for one level (`packages/*`, `plugins/plugin-*`), `**` for any depth, braces (`{apps,tools}/*`) and classes (`[ab]*`), and take packages out again with a leading `!`. Pawl reads them as pnpm does: `**` skips `node_modules`, `bower_components` and dot folders, and a `!` pattern is matched against the package's `package.json`, so `!**/test/**` takes out `packages/test` too. A `**` looks through 20,000 folders at most. `pawl doctor` shows how many packages it found on the `Project` line.

## Rules follow the technology

A monorepo often mixes stacks: a React app, a Vue admin, a Node API. A rule for a technology runs only in the packages that use it, whichever linter you pick. What the root `package.json` depends on counts for the whole repo.

**Biome.** `init` keeps package-specific domains and rules in the root `biome.json`, scoped to each package. Root-relative policy ignores and overrides therefore retain their exact meaning. For example, React rules apply inside `apps/web/**` without changing the Node API package.

**Oxlint.** `.oxlintrc.json` has one override for each such package, with the rules for its technologies and the plugins they need. A plugin switched on at the top would run its own default rules in every package, so it is switched on for that package only:

```json title=".oxlintrc.json"
{
  "plugins": ["import", "promise", "typescript", "unicorn"],
  "overrides": [
    { "files": ["apps/web/**"], "plugins": ["jsx-a11y", "react"], "rules": { "react/jsx-key": "error" } },
    { "files": ["apps/admin/**"], "rules": { "vue/require-prop-types": "error" } }
  ]
}
```

**ESLint.** The flat config holds a block for each such package with the rules for its technologies. A pack that only some packages depend on, such as `react-hooks` or `next`, runs in those packages only, whether the policy names it in `packs` or it switched on by itself: naming `next` does not make its rules check a React library beside the Next.js app. A pack the root depends on, a pack no package depends on, a pack given its own files through `packFiles`, and a pack for a file type of its own, such as `vue` for `.vue` files, run repo-wide.

So React rules apply in the React app and nowhere else. The same goes for Next.js, React Native, Qwik, Solid, Vue, Svelte, Astro, Tailwind CSS, TanStack Query, Drizzle, Playwright and Turborepo. `pawl check` reports a package that starts using a new technology until `pawl sync` has been run. The policy's own [`overrides`](/reference/config/#overrides) come after the packages', so they win.

## Packages that are built first

When ESLint runs rules that need type information, the packages other packages import from must have their types on disk. A package whose `types` or `exports` point at `dist/*.d.ts` that does not exist yet stops ESLint with one setup problem that lists what to build, rather than thousands of findings about `any`. Build the packages first, in CI too. See [Troubleshooting](/guide/troubleshooting/#workspace-packages-are-not-built).

A whole-repo check always stops. A narrowed check, such as `--scope root`, `--changed`, `--since`, named files or the Git hook, only stops when a file it checks reaches an unbuilt package: imports an entry point of it that resolves to nothing, imports a workspace package whose own scripts import one of its runtime dependencies (`dependencies`, `peerDependencies` or `optionalDependencies`, not `devDependencies`) that does, or imports a relative module, a tsconfig `paths` alias or a `#` subpath import that does, followed from file to file. Past 2,000 files or 20 MiB read, a narrowed check stops, and so it does for a bare package name it cannot place when it applies TypeScript's rules itself. A module a tool provides, such as `astro:content`, `virtual:pwa-register` or `$app/stores`, never stops it.

Whether a package needs a build is decided per imported entry point. Pawl finds every import of it, `name` or `name/subpath`, including `import()`, `require()` and `/// <reference types>`, in the files the engine's type-aware rules lint, and in the JavaScript and TypeScript files they import by relative path: TypeScript files for ESLint, and JavaScript files too for Oxlint, whose `oxlint-tsgolint` type-checks both. Neither reads types in the scripts of `.astro`, `.vue` or `.svelte` components, so their imports do not count. Comments, and template literals other than the specifier of an `import()` or `require()`, are not imports. An import counts in a file whose package declares the package, in the package itself, and wherever Node finds it, as after npm or Yarn hoist it to the root. It resolves each one as the importing file sees it: under the tsconfig that owns the file, which is the referenced project that includes it when the nearest `tsconfig.json` is a solution config such as `{ "files": [], "references": [...] }`, with every file that tsconfig extends, and in the mode TypeScript uses for that import (ESM matches `import` conditions, CommonJS `require`; an `import()` is ESM, and a `resolution-mode` attribute sets its own). A tsconfig that sets neither `module` nor `moduleResolution` resolves as the project's TypeScript does by default: as a bundler from TypeScript 6 on. The package needs a build when one of those imports finds no source or declaration file, or only JavaScript for an entry that declares types. As TypeScript does, pawl tries each condition and array entry of an `exports` entry in turn, so a `source` condition after a missing `types` target still finds the source, and it reads `typesVersions` for a package without `exports`. A subpath exported as `null`, and a built package an install has not linked yet, are not something a build fixes, so they do not count either. Imports that are not type entry points never count: stylesheets, JSON, images, `.astro` components and anything else whose `exports` target is not a script, and bundler queries such as `?url`. Nor does a package in a project the importing tsconfig references: the TypeScript language service and `oxlint-tsgolint` read its source in place of its declarations. Pawl asks the project's own TypeScript when it has an API pawl can call; TypeScript 7 has none, so there pawl applies the same rules itself. A whole-repo check reads every script in the repo for these imports, up to 20,000 files or 200 MiB; past that, every subpath the package exports by name that leads to a script must resolve for each package that declares it. The setup problem lists the imports that fail and the type files that are missing, including the declaration next to `main` for a package that declares no types.

## Other languages in the repo

A monorepo can hold more than JavaScript: a Cargo workspace, an iOS app, an Android app. Pawl finds them, keeps Biome, Oxlint and ESLint out of the files their tools write, such as Cargo's `target` folder and Xcode's asset catalogs, and can check them with Clippy, rustfmt, SwiftLint, SwiftFormat and ktlint under the same baseline. See [Rust, Swift and Kotlin](/guide/languages/).

## Root files before the build

Some root files can be checked before any package is built: the repository's own scripts and config. Packs that read types or a package's build output may need the build first. `pawl check --scope root` checks only the files outside every workspace package, and `pawl fix --scope root` fixes only those, so a root check can run first:

```sh
pawl check --scope root   # root scripts and config, before the build
pnpm build
pawl check                # the whole repo
```

The packages are the ones pawl finds in `pnpm-workspace.yaml` and the `workspaces` of the root `package.json`. The scope narrows `--changed`, `--since` and a list of files too: `pawl check --scope root --changed` checks the root files that changed.

Workspace packages that are not built yet stop type-aware ESLint, and Oxlint with `oxlint-tsgolint`, with `workspace-unbuilt` (see [Packages that are built first](#packages-that-are-built-first)). A root-scope check only stops when one of the root files reaches such a package, as any narrowed check does.

## Turborepo

In a Turborepo, `init` also adds `check` and `fix` to `turbo.json` as root tasks, uncached, so `turbo run check` runs pawl with the rest. Pawl checks the whole repo in one run, and a cached result would hide new findings.

## Nx

Under Nx, `init` makes the root a project with `check` and `fix` as uncached targets, so `nx run-many -t check` runs pawl with the rest.

## A shared standard across repos

For a standard shared by many repos rather than many packages, publish a [shared policy](/guide/policy/#a-shared-policy) and extend it from each one.
