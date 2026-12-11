import { RULES } from '../catalog/rules.ts'
import type { PolicyInput } from '../types.ts'

/** A composable policy for accessible web interfaces. */
const accessibility: PolicyInput = {
  rules: {
    ...Object.fromEntries(
      RULES.filter(rule => rule.name.startsWith('jsx-a11y/')).map(rule => [rule.name, 'error'] as const)
    ),
    'biome:a11y/noSvgWithoutTitle': 'error',
    'biome:nursery/noNonScalableViewport': 'error',
    'biome:a11y/useGenericFontNames': 'error'
  }
}

export default accessibility
