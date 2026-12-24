import { satteri } from '@astrojs/markdown-satteri'
import starlight from '@astrojs/starlight'
import { santiSite, scrollableTables } from '@santi020k/site/astro'
import { defineConfig } from 'astro/config'
import starlightLinksValidator from 'starlight-links-validator'

const site = 'https://pawl.santi020k.com'

export default defineConfig({
  site,
  markdown: {
    processor: satteri({
      // The Rules page lays out each row as a card and never scrolls sideways.
      hastPlugins: [({ fileURL }) => (fileURL?.pathname.endsWith('/reference/rules.md') ? [] : scrollableTables())]
    })
  },
  integrations: [
    santiSite(),
    starlight({
      title: 'pawl',
      // The site's description, kept in step with siteDescription in src/metadata.ts. Every doc page has its own.
      description:
        'Fast guardrails for AI-written code: one lint and format standard for Biome, Oxlint, ESLint and Prettier, with a baseline so only new findings fail.',
      favicon: '/favicon.svg',
      customCss: ['./src/styles/tokens.css', './src/styles/starlight.css'],
      // Starlight already emits og:site_name and twitter:card. The per-page og:image comes from the Head override.
      head: [
        // For browsers without SVG favicons. Chrome and Firefox still pick the SVG, since this one names its size.
        { tag: 'link', attrs: { rel: 'icon', href: '/favicon.ico', sizes: '32x32' } },
        { tag: 'link', attrs: { rel: 'apple-touch-icon', href: '/apple-touch-icon.png' } },
        { tag: 'link', attrs: { rel: 'mask-icon', href: '/mask-icon.svg', color: '#3D6B00' } },
        { tag: 'link', attrs: { rel: 'manifest', href: '/site.webmanifest' } },
        { tag: 'meta', attrs: { name: 'theme-color', content: '#14231D', media: '(prefers-color-scheme: dark)' } },
        { tag: 'meta', attrs: { name: 'theme-color', content: '#F5F7F2', media: '(prefers-color-scheme: light)' } },
        // The docs change with each release and have no fixed publication date. Keep TechArticle in JSON-LD.
        { tag: 'meta', attrs: { property: 'og:type', content: 'website' } },
        // Starlight writes the language alone ("en"); Open Graph wants language and territory, as the landing page has.
        { tag: 'meta', attrs: { property: 'og:locale', content: 'en_US' } }
      ],
      components: {
        Footer: './src/components/starlight/Footer.astro',
        Head: './src/components/starlight/Head.astro',
        Hero: './src/components/starlight/Hero.astro',
        MarkdownContent: './src/components/starlight/MarkdownContent.astro',
        Search: './src/components/starlight/Search.astro',
        ThemeSelect: './src/components/starlight/ThemeSelect.astro'
      },
      editLink: {
        baseUrl: 'https://github.com/santi020k/pawl/edit/main/apps/docs/'
      },
      lastUpdated: true,
      // Adds the changelog's versions to its table of contents. See src/route-data.ts.
      routeMiddleware: './src/route-data.ts',
      plugins: [starlightLinksValidator()],
      expressiveCode: {
        themes: ['vitesse-black', 'vitesse-light'],
        // Expressive Code cannot resolve the --surface CSS variable when choosing token colors.
        customizeTheme: theme =>
          theme.ensureMinSyntaxHighlightingColorContrast(5.5, theme.type === 'dark' ? '#1C3129' : '#FFFFFF'),
        defaultProps: { wrap: true },
        styleOverrides: {
          borderRadius: 'var(--ui-radius-lg)',
          borderColor: 'var(--sl-color-hairline)',
          codeBackground: 'hsl(var(--surface))',
          codeFontFamily: 'var(--pawl-font-mono)',
          uiFontFamily: 'var(--pawl-font)',
          frames: {
            editorTabBarBackground: 'hsl(var(--surface-muted))',
            editorActiveTabBackground: 'hsl(var(--surface))',
            editorActiveTabIndicatorTopColor: 'hsl(var(--brand))',
            terminalBackground: 'hsl(var(--surface))',
            terminalTitlebarBackground: 'hsl(var(--surface-muted))',
            terminalTitlebarBorderBottomColor: 'var(--sl-color-hairline)',
            frameBoxShadowCssValue: 'none'
          }
        }
      },
      social: [
        { icon: 'github', label: 'GitHub', href: 'https://github.com/santi020k/pawl' },
        { icon: 'npm', label: 'npm', href: 'https://www.npmjs.com/package/@santi020k/pawl' }
      ],
      sidebar: [
        {
          label: 'Start here',
          items: [
            { label: 'Getting started', slug: 'guide/getting-started' },
            { label: 'Install', slug: 'guide/install' },
            { label: 'Coming from ESLint', slug: 'guide/migrate' },
            { label: 'Our older ESLint configs', slug: 'guide/from-eslint-config' },
            { label: 'Upgrading', slug: 'guide/upgrade' }
          ]
        },
        {
          label: 'Concepts',
          items: [
            { label: 'The ratchet', slug: 'guide/ratchet' },
            { label: 'The policy', slug: 'guide/policy' },
            { label: 'Choosing tools', slug: 'guide/tools' },
            { label: 'Benchmarks', slug: 'guide/benchmarks' },
            { label: 'Packs', slug: 'guide/packs' },
            { label: 'Guards and file checks', slug: 'guide/guards' }
          ]
        },
        {
          label: 'Workflows',
          items: [
            { label: 'Coding agents', slug: 'guide/agents' },
            { label: 'Editors', slug: 'guide/editors' },
            { label: 'CI and hooks', slug: 'guide/ci' },
            { label: 'With Quality', slug: 'guide/quality' },
            { label: 'Monorepos', slug: 'guide/monorepos' },
            { label: 'Rust, Swift and Kotlin', slug: 'guide/languages' },
            { label: 'Troubleshooting', slug: 'guide/troubleshooting' },
            { label: 'Pawl in use', slug: 'guide/in-use' }
          ]
        },
        {
          label: 'Adoption and integration',
          collapsed: true,
          items: [
            { label: 'Existing repos', slug: 'guide/existing-repos' },
            { label: 'Existing ESLint setups', slug: 'guide/existing-eslint' },
            { label: 'Speed and CI tasks', slug: 'guide/speed' }
          ]
        },
        {
          label: 'Reference',
          items: [
            { label: 'CLI', slug: 'reference/cli' },
            { label: 'Configuration', slug: 'reference/config' },
            { label: 'Rules', slug: 'reference/rules' },
            { label: 'API', slug: 'reference/api' },
            { label: 'JSON report', slug: 'reference/report' },
            { label: 'Versioning and support', slug: 'reference/versioning' }
          ]
        },
        { label: 'Changelog', slug: 'changelog' }
      ]
    })
  ]
})
