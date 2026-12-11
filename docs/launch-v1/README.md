# Pawl v1 launch kit

Status: prepared drafts, not published. Owner: Santiago Molina. Target: the Pawl v1.0.0 launch; no publication date is set.

## Qualification before tagging 1.0

0.9.0 shipped the change to policy layer precedence on December 11, 2026. It establishes the new contract. The [release roadmap](../roadmap-0.7.0.md#after-070) calls for the release immediately before 1.0 to need no breaking change and to run for about two weeks in every consuming repository without a P1 bug.

- [ ] Identify the qualifying 0.x release and confirm the consumer list. For each repository, record the installed version, the adoption commit or PR, the first passing full CI run and the end of its observation period.
- [ ] Review P1 reports across that period. Record the result in the release PR.
- [ ] Compare the v1 public API and CLI with the qualifying release. Run the catalog compatibility check, the packed upgrade test and the full repository gate on the final release branch.
- [ ] Refresh the benchmarks and review the launch drafts against the final CLI. Record store submission, approval and public install evidence separately.

## Deliverables

| Deliverable                                | Prepared source                                                 | Release evidence to record                                  |
| ------------------------------------------ | --------------------------------------------------------------- | ----------------------------------------------------------- |
| Claude and Codex store listings            | [Plugin launch plan](../../CONTRIBUTING.md#plugin-stores-at-v1) | Both public listing URLs and successful installation checks |
| ESLint Config Basic recommendation release | [Announcement copy](eslint-config-basic.md)                     | Release version, release URL and updated migration link     |
| Website launch article                     | [Website draft](website.md)                                     | Public URL on santi020k.com                                 |
| Medium launch article                      | [Medium draft](medium.md)                                       | Public Medium URL                                           |

## Publication order

1. Verify the Quality 2.2 candidate against the packed Pawl 1 candidate. Exercise a passing check, a workspace finding, a native-only change and a setup failure. Publish and verify Quality 2.2 before switching consumer pins or advertising structured support. Complete the Pawl v1 release process and verify the npm package, documentation and release notes. Check every draft against the final v1 behavior; these drafts were prepared during v0.5 development.
2. Complete the Claude and Codex store submissions and verify public installation as described in the plugin launch plan. Track pending approval separately from publication. Add store links to the articles only after verification; do not claim availability while review is pending.
3. Prepare and release the ESLint Config Basic recommendation update in its own repository, through its normal release workflow. Choose its version there; do not assume that it also becomes v1. Verify that the recommendation is visible in the published package documentation and release notes.
4. Add the website draft to santi020k.com's existing article format. Use the site's current metadata, language and asset conventions, choose the actual slug and date, and validate the article in the website before deploying through its normal workflow.
5. Publish the Medium draft from Santiago's account after the website article is live. Link the website article as the author's original launch announcement. If publishing the same article verbatim instead of the distinct draft, configure the original website article as its canonical source using Medium's current publishing options.
6. Record all public URLs and verification results in the v1 release pull request. Check links, code formatting, mobile readability, authorship and the final calls to action on both published posts.

## Final editorial checks

- Confirm the title, v1 release status, supported engines, CLI commands and migration limitations against the shipped version.
- Replace editorial notes with verified links and dates. Remove all draft labels before publication.
- Use Pawl's existing brand assets. Prepare the article cover through the website's normal image workflow and verify its crop and alternative text; do not invent a second brand.
- Describe Pawl as Santiago's next-generation linting tool. Do not claim it is objectively the best or fastest without comparative evidence.
- Keep engine distinctions clear: Pawl coordinates policy and checks using Biome, Oxlint and ESLint; it does not replace their implementations or guarantee identical rule coverage.
- Do not announce ESLint Config Basic as deprecated, remove functionality, or automatically migrate users as part of this recommendation.

The drafts are maintained here until the v1 publication work. They have not been added to Medium, deployed on the website, or submitted to either plugin store.
