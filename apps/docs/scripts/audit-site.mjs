import { auditBuiltSite } from '@santi020k/site/verify'
import config from '../og.audit.config.mjs'
import { routes } from './routes.mjs'

const result = await auditBuiltSite({
  distDir: config.directory,
  requiredRoutes: routes,
  siteUrl: config.siteUrl,
  requireLlmsTxt: true
})

for (const { route, message, code } of result.findings) {
  process.stderr.write(`${route} [${code}] ${message}\n`)
}
if (result.ok) process.stdout.write(`Verified ${result.checkedRoutes} pages with Site.\n`)
else process.exitCode = 1
