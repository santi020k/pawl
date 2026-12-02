/**
 * The extensions of the files Biome 2.6.8 parses and can format: JavaScript and TypeScript, JSON,
 * CSS, GraphQL, HTML, and the scripts of Vue, Svelte and Astro files. One list for the formatting
 * API and the guard that checks a fix left each file parsable.
 */
export const BIOME_EXTENSIONS: ReadonlySet<string> = new Set([
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.ts',
  '.tsx',
  '.mts',
  '.cts',
  '.json',
  '.jsonc',
  '.css',
  '.graphql',
  '.gql',
  '.html',
  '.htm',
  '.vue',
  '.svelte',
  '.astro'
])

/**
 * The extensions whose formatter Biome ships switched off: it formats HTML only where biome.json
 * sets `html.formatter.enabled`, which pawl's standard does not.
 */
export const FORMATTER_OFF_BY_DEFAULT: ReadonlySet<string> = new Set(['.html', '.htm'])
