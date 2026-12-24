import { readdirSync } from 'node:fs'
import { sep } from 'node:path'

/**
 * Pages other projects link to from places that cannot be corrected, with the anchors that must stay.
 * The archived @santi020k/eslint-config-basic and @santi020k/eslint-config-santi020k send their users
 * to the migration guide from their npm READMEs, so it never moves. Add to these lists; remove nothing.
 */
export const permanentPages = {
  '/guide/migrate/': [
    'from-eslint-config-basic',
    'from-eslint-config-santi020k',
    'before-you-start',
    'convert-a-legacy-config',
    'file-specific-rules',
    'workspace-projects',
    'large-scoped-configs',
    'adopting-the-standard',
    'partial-migrations',
    'what-it-writes',
    'how-rules-are-carried-over',
    'shared-configs',
    'ignores',
    'onto-a-company-policy',
    'options',
    'extending-a-policy-with-file-overrides'
  ]
}

// Use the source list so a missing output page fails verification too. A permanent page is required
// even when its source is gone.
const pages = readdirSync('src/content/docs', { recursive: true })
  .filter(file => /\.mdx?$/u.test(file))
  .map(file => `/${file.replaceAll(sep, '/').replace(/\.mdx?$/u, '')}/`)

export const routes = ['/', ...[...new Set([...pages, ...Object.keys(permanentPages)])].sort(), '/404.html']
