import { symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { ESLint } from 'eslint'
import { describe, expect, it } from 'vitest'
import { applyBaseline, parseBaseline } from '../src/check/baseline.ts'
import { runBiome } from '../src/engines/biome/run.ts'
import { runOxlint } from '../src/engines/oxlint/run.ts'
import { defaultPolicy, effectiveRules, eslint } from '../src/index.ts'
import { loadPolicy } from '../src/policy/load.ts'
import { applyPlan } from '../src/setup/plan.ts'
import { planSync } from '../src/setup/sync.ts'
import { jsxAccessibilityPluginRoot } from './fixtures/eslint/plugins.ts'
import { link, project } from './helpers.ts'

const preset = '@santi020k/pawl/policies/accessibility'
const hidden = 'jsx-a11y/no-aria-hidden-on-focusable'
const label = 'jsx-a11y/control-has-associated-label'
const bad = 'export const Save = () => <button type="button" aria-hidden="true">Save</button>\n'
const empty = 'export const Close = () => <button type="button" />\n'
const good = 'export const Close = () => <button type="button" aria-label="Close" />\n'

const fixture = (engine: 'biome' | 'oxlint' | 'eslint'): string => {
  const root = project({
    'package.json': { name: 'fixture', type: 'module', dependencies: { react: '^19.0.0' } },
    'team.json': { rules: { 'no-console': 'off' }, ignore: ['vendor'] },
    'pawl.config.json': { engine, extends: ['./team.json', preset], rules: { [hidden]: 'warn' } },
    'bad.jsx': bad,
    'empty.jsx': empty,
    'good.jsx': good
  })
  link(root)
  return root
}

describe('the shared accessibility policy', () => {
  it('leaves opt-in checks to engine defaults and keeps React checks in React projects', async () => {
    expect(effectiveRules(defaultPolicy(), { technologies: ['react'] }).has(label)).toBe(false)
    const policy = await loadPolicy(fixture('biome'))
    expect(effectiveRules(policy, { technologies: [] }).has(label)).toBe(false)
  })

  it.each(['biome', 'oxlint'] as const)('composes policies and checks accessible controls with %s', async engine => {
    const root = fixture(engine)
    const policy = await loadPolicy(root)
    expect(policy.rules).toMatchObject({ 'no-console': 'off', [hidden]: 'warn', [label]: 'error' })
    expect(policy.ignore).toContain('vendor')
    applyPlan(await planSync(root))
    const run = engine === 'biome' ? runBiome : runOxlint
    const result = await run({ root, files: ['bad.jsx', 'empty.jsx', 'good.jsx'] })
    expect(result.findings.filter(item => item.rule === hidden || item.rule === label)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ file: 'bad.jsx', rule: hidden, severity: 'warn' }),
        expect.objectContaining({ file: 'empty.jsx', rule: label, severity: 'error' })
      ])
    )
    expect(result.findings.filter(item => item.file === 'good.jsx')).toEqual([])
    const previous = engine === 'biome' ? 'biome:a11y/noAriaHiddenOnFocusable' : `oxlint:${hidden}`
    expect(
      applyBaseline(
        result.findings.filter(item => item.rule === hidden),
        parseBaseline({
          version: 1,
          findings: { 'bad.jsx': { [previous]: 1 } },
          suppressions: {}
        })
      )
    ).toEqual({ fresh: [], baselined: 1, canShrink: false })
  })

  it('checks mobile zoom in HTML and font fallbacks in CSS outside React projects', async () => {
    const root = project({
      'package.json': { name: 'docs' },
      'pawl.config.json': { extends: preset },
      'viewport.html': '<meta name="viewport" content="user-scalable=no">\n',
      'style.css': 'button { font-family: Arial; }\n',
      'accessible.html': '<meta name="viewport" content="width=device-width, initial-scale=1">\n'
    })
    link(root)
    applyPlan(await planSync(root))
    const { findings } = await runBiome({ root, files: ['viewport.html', 'style.css', 'accessible.html'] })
    expect(findings).toContainEqual(
      expect.objectContaining({ file: 'viewport.html', rule: 'biome:nursery/noNonScalableViewport' })
    )
    expect(findings).toContainEqual(
      expect.objectContaining({ file: 'style.css', rule: 'biome:a11y/useGenericFontNames' })
    )
    expect(findings.filter(finding => finding.file === 'accessible.html' && finding.rule.includes('Viewport'))).toEqual(
      []
    )
  })

  it('runs the same policy with the project JSX accessibility plugin in ESLint', async () => {
    const root = fixture('eslint')
    symlinkSync(jsxAccessibilityPluginRoot, join(root, 'node_modules/eslint-plugin-jsx-a11y'))
    const runner = new ESLint({ cwd: root, overrideConfigFile: true, overrideConfig: await eslint({ root }) })
    const [invalid, unnamed, valid] = await runner.lintFiles(['bad.jsx', 'empty.jsx', 'good.jsx'])
    expect(invalid?.messages).toContainEqual(expect.objectContaining({ ruleId: hidden, severity: 1 }))
    expect(unnamed?.messages).toContainEqual(expect.objectContaining({ ruleId: label, severity: 2 }))
    expect(valid?.messages.filter(message => message.ruleId?.startsWith('jsx-a11y/'))).toEqual([])
  })
})
