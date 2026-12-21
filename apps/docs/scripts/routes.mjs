import { readdirSync } from 'node:fs'
import { sep } from 'node:path'

// Use the source list so a missing output page fails verification too.
export const routes = [
  '/',
  ...readdirSync('src/content/docs', { recursive: true })
    .filter(file => /\.mdx?$/u.test(file))
    .map(file => `/${file.replaceAll(sep, '/').replace(/\.mdx?$/u, '')}/`)
    .sort(),
  '/404.html'
]
