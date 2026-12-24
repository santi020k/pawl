import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { auditBuiltSite } from '@santi020k/site/verify'
import config from '../og.audit.config.mjs'
import { permanentPages, routes } from './routes.mjs'

const result = await auditBuiltSite({
  distDir: config.directory,
  requiredRoutes: routes,
  siteUrl: config.siteUrl,
  requireLlmsTxt: true
})
const problems = result.findings.map(({ route, message, code }) => `${route} [${code}] ${message}`)

const redirected = readFileSync(join(config.directory, '_redirects'), 'utf8')
  .split('\n')
  .map(line => line.trim().split(/\s+/u)[0])

for (const [route, anchors] of Object.entries(permanentPages)) {
  if (redirected.some(from => from === route || `${from}/` === route)) {
    problems.push(`${route} [permanent-page] _redirects sends this address away. Other projects link to it for good.`)
  }

  const file = join(config.directory, route, 'index.html')
  if (!existsSync(file)) {
    problems.push(`${route} [permanent-page] The page was not built. Other projects link to it for good.`)
    continue
  }

  const html = readFileSync(file, 'utf8')
  for (const anchor of anchors) {
    if (!html.includes(` id="${anchor}"`)) problems.push(`${route}#${anchor} [permanent-page] The anchor is gone.`)
  }
}

for (const problem of problems) process.stderr.write(`${problem}\n`)
if (result.ok && problems.length === 0) process.stdout.write(`Verified ${result.checkedRoutes} pages with Site.\n`)
else process.exitCode = 1
