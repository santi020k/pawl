# Why I’m moving from ESLint Config Basic to Pawl

_I wanted teams to share a code standard even when they use different tools, and a way to adopt that standard on repositories that already ship._

I built ESLint Config Basic after writing the same flat config for one more TypeScript project. A package was a good home for that work. It gave me a repeatable starting point for React, Astro, and the other stacks I used.

The harder question came later. How could I change what we enforce without first cleaning up years of findings? I also wanted to keep the ESLint plugins a project depended on while giving newer stacks the option to run Biome or Oxlint.

[Pawl 1.0](https://github.com/santi020k/pawl/releases/tag/v1.0.0) is my answer. ESLint Config Basic is moving to maintenance mode. Existing installs and docs remain available. Pawl is where I’ll develop new features, and it’s what I recommend for new projects.

## Start with the standard you want to enforce

In Pawl, the rules live in a policy that projects can share. Pick Biome, Oxlint, or ESLint for linting, and Biome or Prettier for formatting. Use optional packs when a check needs a particular ESLint plugin. If a repository depends on a custom rule or a framework plugin, keeping ESLint is a straightforward place to start.

Engine choice affects coverage. I use `pawl doctor` to see where rules need another engine, plugin, or manual adjustment. The underlying tools still report their own rule names, which makes it easier to trace a finding back to the right documentation.

## Turn existing findings into a decision you can review

Say a file already has two findings for a rule. A baseline records that count. A third finding exceeds the allowance. When the team fixes one, it can commit a lower count so future changes are held to the improvement.

I like that the allowance lives in a file I can review. It lets an established project adopt a standard and start enforcing it on day one. The work of cleaning up the old findings can happen in smaller changes. Increasing the allowance is a decision to review, just like changing a rule.

## Give coding agents feedback that fits the change

A coding agent can touch several files before I read the diff. When I ask it to verify those edits, I want the report scoped to the same set of files. For a project with Pawl installed, this command emits one JSON line per finding, including fix guidance when available.

```sh
pnpm exec pawl check src/example.ts --format agent
```

The baseline can also flag new disable comments and weaker tests. Those checks help catch changes that make a failing check disappear without addressing the underlying problem. I still run the full checks in CI and review the behavior of the change.

## Preview the move before changing your project

If you already use ESLint Config Basic, start in your repository root.

```sh
npx @santi020k/pawl migrate --dry-run
```

Review the report for differences in rule options, coverage, and file scopes. You can keep ESLint as the lint engine while you adopt Pawl. Run your normal project checks before removing the old package.

Read the [migration guide](https://pawl.santi020k.com/guide/migrate/), explore the [Pawl documentation](https://pawl.santi020k.com/), or read my [announcement on santi020k.com](https://santi020k.com/blog/from-eslint-config-basic-to-pawl/).
