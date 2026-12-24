/**
 * The social cards for the doc pages, one per page, written to public/og/ before `astro build`.
 * The Head override reads them from /og/<page>.webp, the file name @santi020k/og derives from the URL.
 * The landing page keeps its hand-made card, public/og.jpg.
 */
import { createPathCards } from '@santi020k/og'
import { collectContentCards } from '@santi020k/og/content'
import { createPresetRenderer, definePresetConfig } from '@santi020k/og/presets'

const badges = { changelog: 'Changelog', guide: 'Guide', reference: 'Reference' }

// Short, intentional card copy can differ from a page's search description and navigation title.
const cardCopy = new Map([
  ['changelog', { description: 'What changed in each release, and what is merged for the next one.' }],
  ['guide/editors', { description: 'See pawl findings in VS Code, Zed, Vim and Emacs, and format on save.' }],
  ['guide/in-use', { description: 'The repos pawl checks today, and what moving to it changed in each.' }],
  ['guide/languages', { description: 'Check them with their own tools and the same baseline.' }],
  ['guide/migrate', { description: 'Move from eslint-config-basic, eslint-config-santi020k or any flat config.' }],
  ['guide/upgrade', { description: 'Move to a new pawl release and the tool versions it expects.' }],
  [
    'guide/tools',
    {
      title: 'Choose your linters and formatters',
      description: 'Use the tools your languages need, with one policy and baseline.'
    }
  ],
  [
    'guide/from-eslint-config',
    {
      title: 'From eslint-config-basic to pawl',
      description: 'What to remove, what to install, and how rules and commands map.'
    }
  ],
  [
    'guide/agents',
    {
      title: 'Lint guardrails for coding agents',
      description: 'Actionable findings across your project’s languages.'
    }
  ],
  [
    'guide/ratchet',
    {
      description: 'Keep existing findings. Block new ones.'
    }
  ]
])

// A card has room for about two lines of description. A page's description is written for search results and runs
// longer, so a long one gives the card its first sentence or clause instead of being cut off mid-phrase.
const cardDescription = description => {
  if (description.length <= 105) return description

  const end = /[.:]\s/u.exec(description)?.index

  return end === undefined ? description : `${description.slice(0, end)}.`
}

const docs = () =>
  collectContentCards({
    directory: 'src/content/docs',
    map: entry => {
      const title = entry.frontmatter.title
      const description = entry.frontmatter.description

      if (typeof title !== 'string') return null

      const copy = cardCopy.get(entry.slug)

      return {
        badge: badges[entry.slug.split('/')[0]] ?? 'Docs',
        description: copy?.description ?? (typeof description === 'string' ? cardDescription(description) : undefined),
        title: copy?.title ?? title
      }
    }
  })

const extra = createPathCards([
  {
    pathname: '/404',
    data: { badge: 'Docs', title: 'Page not found', description: 'Fast guardrails for AI-written code.' }
  }
])

const preset = {
  brand: { domain: 'pawl.santi020k.com', logo: 'public/favicon.svg', name: 'pawl' },
  theme: {
    accent: '#BCF34F',
    background: '#14231D',
    foreground: '#E9F0EA',
    muted: '#B4C0B6',
    panel: '#1B3028'
  },
  variant: 'docs'
}

const withoutSpaces = text => text.replaceAll(/\s+/gu, '')

// The preset ends copy that doesn't fit in an ellipsis, or leaves it out, and says nothing. Its SVG output has the
// same layout with the lines as text, so a card whose lines lack some of its copy stops the generation.
const assertCopyFits = async cards => {
  const render = createPresetRenderer(preset)
  const cut = []

  for (const { data, output } of cards) {
    const svg = String(
      await render(data, { format: 'svg', height: 630, outputPath: output, root: import.meta.dirname, width: 1200 })
    )
    const lines = [...svg.matchAll(/<text[^>]*>([^<]*)<\/text>/gu)].map(([, line]) =>
      line
        .replaceAll('&#39;', "'")
        .replaceAll('&quot;', '"')
        .replaceAll('&lt;', '<')
        .replaceAll('&gt;', '>')
        .replaceAll('&amp;', '&')
    )
    const shown = withoutSpaces(lines.join(''))

    for (const copy of [data.title, data.description ?? ''])
      if (!shown.includes(withoutSpaces(copy))) cut.push(`${output} cuts "${copy}" (shown: "${lines.join(' ')}")`)
  }

  if (cut.length > 0)
    throw new Error(`Social cards have no room for their text. Shorten it in cardCopy:\n${cut.join('\n')}`)

  return cards
}

export default definePresetConfig({
  cards: async () => assertCopyFits([...(await docs()), ...extra]),
  clean: true,
  concurrency: 'auto',
  outputDirectory: 'public/og',
  preset
})
