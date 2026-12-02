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

A whole-repo check always stops. A narrowed check, such as `--scope root`, `--changed`, `--since`, named files or the Git hook, only stops when a file it checks reaches an unbuilt package's entry point that resolves to no file, directly, through a workspace package that depends on it, or through relative imports and tsconfig `paths` aliases, so a pre-commit hook still runs before the build for commits that do not reach one. Whether a package needs a build is decided per imported entry point. Pawl finds every import of it, `name` or `name/subpath`, in the packages that depend on it and at the root, and resolves each one as the importing file sees it: under its own nearest `tsconfig.json`, or the root's, with every file that tsconfig extends, and in its module mode (ESM matches `import` conditions, CommonJS `require`). The package needs a build when one of those imports resolves to no file, source or declaration. An entry point nothing imports, or a condition the importer does not match, does not count. Pawl asks the project's own TypeScript, so `paths`, `exports` patterns, extensions and the other rules follow TypeScript exactly; without an installed `typescript`, it applies those rules itself. Past 2,000 files or 20 MiB read, every subpath the package exports by name must resolve for each package that depends on it. The setup problem lists the imports that fail and the declared type files that are missing.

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
