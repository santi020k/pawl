// The ESLint toolkit for pawl. It is a list of dependencies and nothing more: pawl finds ESLint,
// typescript-eslint and the plugins of its packs through this package, so a project does not
// install them one by one. A copy the project installs itself always wins over this one.
import { createRequire } from 'node:module'

/** @type {{ dependencies: Record<string, string> }} */
const manifest = createRequire(import.meta.url)('./package.json')

/** The packages this toolkit brings, by name. */
export const packages = Object.keys(manifest.dependencies)
