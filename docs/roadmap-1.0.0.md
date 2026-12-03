# Roadmap for 1.0.0

<!-- cspell:words Coolstead -->

1.0.0 is the release that makes the promise on [Versioning and support](../apps/docs/src/content/docs/reference/versioning.md) binding. It adds no feature. It is 0.9.x with the "Before 1.0" notes taken out, published once the release before it has shown that it needed no breaking change.

The path there: [0.8.0](roadmap-0.8.0.md) makes every promise on the versioning page true and checked by CI; [0.9.0](roadmap-0.9.0.md) finishes the features 1.0 ships with and starts the store reviews; 1.0.0 freezes and launches. There is no release candidate.

## When 1.0.0 can be cut

All of these hold, and the release pull request records the evidence for each:

- [ ] The last 0.9.x needed no breaking change, measured by the release guards 0.8.0 adds: no rule turned on or raised, no stable export removed, no config key or CLI flag removed, `reportVersion` still `1`.
- [ ] The last 0.9.x has run in every repository that uses pawl (Quality, Coolstead, Astro Doctor, Lumen and the website) for about two weeks without a P1 bug. A P1 bug resets the two weeks after its fix ships.
- [ ] Windows, Linux and macOS are required checks, and Node 22 and 24 both pass.
- [ ] Every Biome and Oxlint pin is the version the last 0.9.x shipped, or a newer one that ran in the consumers for the same two weeks.
- [ ] The Claude and Codex store submissions are in review or approved (see [Plugin stores at v1](../CONTRIBUTING.md#plugin-stores-at-v1)).
- [ ] No open issue is labelled as a 1.0 blocker.

## What 1.0.0 changes

- [ ] Remove every "Before 1.0" note: `versioning.md`, `api.md`, `install.mdx`, `getting-started.mdx` and `packages/pawl/README.md`. The changelog keeps its "Versions before 1.0" section.
- [ ] `init` writes `^1.0.0` for pawl and the policy package.
- [ ] `@santi020k/pawl` and `@santi020k/pawl-policy` go to 1.0.0 together (they are a fixed group in `.changeset/config.json`). The changeset is a `major` with notes that say nothing breaks from the last 0.9.x.
- [ ] `api.md` and the baseline and config schemas are the ones the release guards compare from then on.

## Launch

Follow the publication order in the [v1 launch kit](launch-v1/README.md): release, store listings verified, the ESLint Config Basic recommendation, the website article, then Medium. Record every public URL in the release pull request. Do not claim store availability before both listings install.

## After 1.0.0

1.x minors add, 1.x patches fix, as the versioning page says. Candidates for 1.1 and later: `pawl lsp`, Oxfmt as a formatter, approved and retired AI models in the policy, and the Oxlint type-aware sidecar if 0.9.0 does not ship it. A change that would break the promise waits for 2.0 and goes through a deprecation in a 1.x minor first.
