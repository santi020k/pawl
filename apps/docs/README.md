# pawl website and docs

The site for [pawl.santi020k.com](https://pawl.santi020k.com): a landing page built with [Site v1](https://site.santi020k.com) and [Lumen UI](https://lumen.santi020k.com), and the documentation, built with [Astro Starlight](https://starlight.astro.build).

```sh
pnpm docs:dev     # from the repo root
pnpm docs:build   # writes the social cards, builds, and fails on a broken internal link
pnpm --filter @santi020k/pawl-docs run typecheck   # astro check
pnpm --filter @santi020k/pawl-docs run doctor      # Astro Doctor
```

The docs build needs Node 22.23.4 or newer. `astro check` does not support TypeScript 7 yet, so this package type-checks with TypeScript 6 from the `astro-check` catalog in `pnpm-workspace.yaml`. The library still uses TypeScript 7.

## Layout

| Path                                                  | What it is                                                                                                                                   |
| ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/pages/index.astro`                               | The landing page, composed from Lumen components                                                                                             |
| `src/layouts/Landing.astro`                           | SiteDocument with Pawl metadata and Starlight's theme setting                                                                                |
| `src/content/docs/`                                   | The doc pages. `reference/rules.md` is generated; do not edit it by hand                                                                     |
| `src/content.config.ts`                               | The `docs` collection, and `releases`, the history the changelog page shows                                                                  |
| `src/history.ts`                                      | Reads that history from the changelogs, the tags and the changesets; tested with Node                                                        |
| `src/releases.ts`                                     | The history as the changelog, its table of contents and the landing page use it                                                              |
| `src/route-data.ts`                                   | Starlight route middleware: adds the versions to the changelog's table of contents                                                           |
| `src/components/`                                     | `Terminal`, `RatchetChart` and `PawlMark`, used on both the landing page and docs, and `Releases` for the changelog page                     |
| `src/components/landing/`                             | The landing header with its mobile menu (a Lumen `Drawer`), the footer, and `facts.ts`: numbers read at build time                           |
| `src/components/starlight/`                           | Starlight overrides: `Head` (social card, JSON-LD), `Footer` (credit line), `Hero` (the 404 page), `MarkdownContent` (the Rules page layout) |
| `src/data/demo.ts`                                    | Recorded runs of the pawl CLI, shown in the terminals                                                                                        |
| `src/pages/llms*.txt.ts`, `src/pages/[...slug].md.ts` | `llms.txt`, `llms-full.txt` and a Markdown copy of each doc page, built by `_llms.ts`                                                        |
| `src/metadata.ts`                                     | The site URL, name, author, package facts and the JSON-LD nodes that both heads share                                                        |
| `src/styles/tokens.css`                               | The brand tokens, in the HSL format Lumen's semantic tokens use                                                                              |
| `src/styles/starlight.css`                            | Maps the tokens onto Starlight's color scale and fonts                                                                                       |
| `src/assets/`, `public/`                              | The mark, the hero art, the favicon, the social card, `robots.txt` and `site.webmanifest`                                                    |
| `public/_redirects`                                   | Cloudflare Pages redirects for pages that moved                                                                                              |
| `og.config.mjs`                                       | The doc pages' social cards, written by `@santi020k/og` to `public/og/` (not committed)                                                      |
| `og.audit.config.mjs`                                 | The settings for `santi-og audit`, which checks the built site's metadata                                                                    |

## Changelog

`/changelog/` shows every release, newest first, and nothing on it is written by hand. At build time, the `releases` collection reads:

- `packages/*/CHANGELOG.md`, which `quality release version` writes on a release branch. Pawl, the policy and the ESLint toolkit share one version. Each release includes the notes of the packages available in that version.
- The `v<version>` tags, for each release's date. A version without a tag is shown as not on npm yet. The release workflow creates the tag after publishing, then starts the docs deploy, so the page shows the release within minutes of it.
- The changesets in `.changeset/`, as "Next release" at the top, when there are any.

The landing page's version badge and its `softwareVersion` in the JSON-LD come from the same history. A clone without tags, such as a shallow one, shows no dates and falls back to the newest version in the changelogs.

`pnpm --filter @santi020k/pawl-docs run test` runs the tests of `src/history.ts`.

## Site verification and accessibility

Every docs build runs Site’s static audit on the landing page, the 404 page and the routes derived from the Markdown and MDX sources. It checks links and fragments, assets, image alternatives, metadata, headers and sitemap coverage.

CI runs the browser checks after `pnpm ok` on Node 22. To run them locally, start with a fresh build. Install Playwright’s Chromium shell once and again after Playwright upgrades.

```sh
pnpm --filter @santi020k/pawl-docs exec playwright-core install chromium --only-shell
pnpm docs:build
pnpm --filter @santi020k/pawl-docs test:a11y
```

The suite serves `dist` locally with the production headers. It checks every route with axe in both themes at 320 and 1440 pixels, watches for page errors and horizontal overflow, and exercises keyboard navigation. Site provides the landing page skip link and the labelled scroll regions for Markdown tables. The Rules page lays out rows as individual entries. Wide tables get a tab stop only while they overflow.

## Social cards

The landing page uses the hand-made `public/og.jpg`. Every doc page gets its own card: `pnpm run og` (also the first step of `build`) reads each page's title and description and writes `public/og/<page>.webp`. The `Head` override points `og:image` and `twitter:image` at it.

`cardCopy` in `og.config.mjs` provides dedicated titles and descriptions for cards that need shorter wording. These overrides affect the image only; page titles and search descriptions keep their own wording. Other cards use the page title and a shortened description. `santi-og generate` stops with an error when a card has no room for its whole title or description, so add shorter wording to `cardCopy` then. Keep card copy specific to supported capabilities while allowing for the project's different languages and tools.

`@santi020k/og` also writes the metadata on both halves of the site. SiteDocument renders `MetadataHead` with the hand-made card, and the Starlight `Head` override adds the card tags to Starlight's own. Both add JSON-LD from the library's schema helpers: `WebSite`, `SoftwareApplication` and `SoftwareSourceCode` on the landing page, `TechArticle` and `BreadcrumbList` on each doc page.

`pnpm --filter @santi020k/pawl-docs run audit` checks the built `dist/`: titles, descriptions, canonicals, robots, Open Graph and X tags, JSON-LD, that every social image exists at 1200×630, the sitemap, `robots.txt`, and `llms.txt` with the Markdown copy of every page. CI and the deploy workflow run it after the build.

`public/_headers` gives each Markdown copy an HTTP `Link` header pointing to the equivalent HTML page as canonical. Cloudflare Pages applies these headers to static files; Astro's development and preview servers do not. After deployment, check a nested page such as `/guide/ratchet.md` and a top-level page such as `/changelog.md` with `curl -I`.

The production alias `pawl-docs.pages.dev` also serves the site, with canonical tags pointing to the custom domain. Redirecting that hostname requires a Cloudflare Bulk Redirect; Pages `_redirects` does not support hostname matching. Configure only the production alias, preserve paths and query strings, and leave preview deployment hostnames available. Verify the homepage and a nested documentation path after enabling the redirect.

## Deploy

`.github/workflows/deploy-docs.yml` runs on every push to `main` and on demand from the Actions tab. `quality deploy plan` compares the docs with their last recorded deployment, so a push that changes nothing the site reads, such as pawl's own source or tests, installs and builds nothing. When the docs changed, the workflow builds the site, and `quality deploy run` (the `deploy` section of `quality.yml`) writes `release.json`, deploys `dist` to the Cloudflare Pages project `pawl-docs` with `wrangler pages deploy`, checks that the live pages answer and serve this commit, and records the deployment. Quality's inspect-metadata action then reads the live pages' social and search metadata. A push that brings a new, untagged version is the exception: the release workflow deploys that one, after it has created the tag, so a release builds the site once. Use the `force` input to deploy what has not changed, for example after rotating a secret. It uses the GitHub environment `docs-production`, which gets two secrets from Doppler (project `pawl`, config `prd`) through a Doppler sync. Change them in Doppler, not in GitHub:

| Secret                  | What it is                                               |
| ----------------------- | -------------------------------------------------------- |
| `CLOUDFLARE_API_TOKEN`  | An API token with the Cloudflare Pages: Edit permission  |
| `CLOUDFLARE_ACCOUNT_ID` | The Cloudflare account that owns the `pawl-docs` project |

The first run creates the `pawl-docs` Pages project (Direct Upload, production branch `main`) when the account does not have it. Then add `pawl.santi020k.com` as its custom domain once, in the Cloudflare dashboard, which also writes the DNS record. Every deploy after that goes through the workflow.

## The brand

Index pairs a forest-green canvas with pale mint text and lime accents.

| Token        | Dark      | Light     |
| ------------ | --------- | --------- |
| Canvas       | `#14231D` | `#F5F7F2` |
| Surface      | `#1B3028` | `#FFFFFF` |
| Line         | `#3E564B` | `#C9D2C6` |
| Ink          | `#E9F0EA` | `#0E1210` |
| Brand (text) | `#BCF34F` | `#3D6B00` |

Buttons use lime `#BCF34F` with near-black text in both themes. Every text color meets WCAG AA on its background. Type is Geist and Geist Mono.

The Pawl mark is a six-tooth lime ratchet wheel on a forest-green tile. The browser and landing page footer use `public/favicon.svg`. Both navigation headers use the unboxed wheel in `public/mask-icon.svg` beside the wordmark. When the mark changes, re-render the ICO, web manifest icons, Apple touch icon and plugin icon.

The hero illustration in `src/assets/index-wheel.svg` places the Index wheel on a graduated dial. The landing social card in `public/og.jpg` pairs that illustration with the headline at 1200×630.

## Notes

- The terminals show real CLI output. After changing pawl's output format, re-run the commands on a small repo and update `src/data/demo.ts`.
- `biome.json` here turns on Biome's full HTML support, so the linter sees what `.astro` templates use. Without it, every import used only in a template is reported as unused.
- The landing page stores the theme under Starlight's `starlight-theme` key, so a choice made on either side carries over.
- Lumen 6 components use the Pawl palette and Geist fonts from `tokens.css`, which also styles inline links.

## Biome scopes

Pawl's own docs migration preserves the former file as `apps/docs/biome.before-root-scopes.json`. Biome 2.6.8 accepts `html.experimentalFullSupportEnabled` inside overrides but does not apply it there. The docs' original HTML support is therefore explicitly enabled at the top level of this repository's root config. All 12 existing HTML-family source files are Astro files in `apps/docs`; this preserves their parser behavior. This is a repository-specific choice, not a Pawl default or an automatic consumer migration. Other repositories must review their own parser boundaries. Roll back by restoring the preserved config and the prior Pawl version together; do not combine the old nested config with the new scope contract.
