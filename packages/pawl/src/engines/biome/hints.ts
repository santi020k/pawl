import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { getRule, scopedRule } from '../../catalog/rules.ts'
import { makeIgnore } from '../../project/ignores.ts'
import type { Policy } from '../../types.ts'
import { EARLY_FRONTMATTER_ADVICE, earlyFrontmatterEnd } from './astro.ts'

/**
 * Biome's HTML rules that read a custom element, such as `<lumen-tabs>`, as an interactive native
 * element, and cannot see the role or the ARIA states the element sets for itself at runtime.
 * They have no option to skip custom elements (Biome 2.6.8); the JSX versions of the same rules do skip them.
 */
export const CUSTOM_ELEMENT_RULES = [
  'a11y/noInteractiveElementToNoninteractiveRole',
  'a11y/useSemanticElements',
  'a11y/useAriaPropsSupportedByRole'
]

/** The HTML files Biome lints as HTML. Its HTML rules reach component templates only with full support switched on. */
const HTML_FILES = ['.html']

const isNameCharacter = (character: string): boolean =>
  (character >= 'a' && character <= 'z') ||
  (character >= 'A' && character <= 'Z') ||
  (character >= '0' && character <= '9') ||
  character === '-' ||
  character === '_' ||
  character === '.'

/** True when the markup opens a custom element: a tag whose name starts with a letter and has a hyphen. One pass. */
export const hasCustomElement = (markup: string): boolean => {
  let index = markup.indexOf('<')

  while (index !== -1) {
    const first = markup[index + 1] ?? ''

    if (first >= 'a' && first <= 'z') {
      let end = index + 2
      let hyphen = false

      while (end < markup.length && isNameCharacter(markup[end] ?? '')) {
        hyphen ||= markup[end] === '-'
        end++
      }

      if (hyphen) return true

      index = markup.indexOf('<', end)
    } else {
      index = markup.indexOf('<', index + 1)
    }
  }

  return false
}

/** How many files a hint names before it counts the rest. */
const NAMED = 3

const listed = (files: readonly string[]): string => {
  const rest = files.length - NAMED

  return rest > 1 ? `${files.slice(0, NAMED).join(', ')} and ${rest} more` : files.join(', ')
}

const read = (root: string, file: string): string | undefined => {
  try {
    return readFileSync(join(root, file), 'utf8')
  } catch {
    return undefined
  }
}

/** True when an override of the policy turns every one of the custom-element rules off for the file. */
const customElementRulesOff = (policy: Policy, file: string): boolean => {
  const off = new Set<string>()

  for (const override of policy.overrides) {
    if (!makeIgnore(override.files)(file)) continue

    for (const [name, level] of Object.entries(override.rules)) {
      const biomeRule = scopedRule(name, 'biome') ?? getRule(name)?.biome

      if (biomeRule && CUSTOM_ELEMENT_RULES.includes(biomeRule)) {
        if (level === 'off') off.add(biomeRule)
        else off.delete(biomeRule)
      }
    }
  }

  return CUSTOM_ELEMENT_RULES.every(rule => off.has(rule))
}

/** What the doctor says about files Biome reads in a way that needs a person's attention. */
export interface BiomeFileHints {
  /** Files Biome cannot parse, and the way around it. */
  problems: string[]
  /** Advice that changes nothing by itself: rules that misfire on files of this project. */
  limitations: string[]
}

/**
 * Look through the Astro and HTML files Biome reads, by their text only. `lints` is false when
 * Biome only formats, and then its HTML rules do not run.
 */
export const biomeFileHints = (
  root: string,
  policy: Policy,
  files: readonly string[],
  lints: boolean
): BiomeFileHints => {
  const problems: string[] = []
  const early = files.flatMap(file => {
    if (!file.endsWith('.astro')) return []

    const text = read(root, file)
    const end = text === undefined ? undefined : earlyFrontmatterEnd(text)

    return end ? [`${file} (line ${end.line})`] : []
  })

  if (early.length > 0) {
    problems.push(
      `Biome cannot parse ${listed(early)}: a line that is "---" inside the frontmatter ends it early. ${EARLY_FRONTMATTER_ADVICE}`
    )
  }

  const custom = lints
    ? files.filter(file => {
        if (!HTML_FILES.some(extension => file.endsWith(extension))) return false

        const text = read(root, file)

        return text !== undefined && hasCustomElement(text) && !customElementRulesOff(policy, file)
      })
    : []
  const limitations =
    custom.length > 0
      ? [
          `${listed(custom)} use${custom.length === 1 ? 's' : ''} custom elements, which Biome's HTML rules ${CUSTOM_ELEMENT_RULES.map(rule => rule.split('/')[1]).join(', ')} read as interactive native elements. If they report what the elements' own roles make right, turn them off for those files in an override, by their biome: names.`
        ]
      : []

  return { problems, limitations }
}
