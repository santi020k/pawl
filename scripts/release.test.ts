import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  apiChanges,
  breakingAllowed,
  type Cli,
  type Contract,
  changelogSection,
  cliChanges,
  compareVersions,
  contentProblems,
  contractBase,
  contractChanges,
  exportsChanges,
  firstPublishProblem,
  type NpmState,
  nodeChanges,
  npmStateFrom,
  type PackState,
  type PolicyPackage,
  packChanges,
  peerChanges,
  policyPackageChanges,
  type ReleasePackage,
  type RuleState,
  rangeFloor,
  releaseBranchVersion,
  releaseNotes,
  releaseVersion,
  reportVersionChanges,
  type SourceInput,
  type Standard,
  schemaChanges,
  sourceProblems,
  standardChanges,
  versionChanges,
  workflowCommand
} from './release.ts'

const changelog =
  '# @santi020k/pawl\n\n## 1.2.0\n\n### Minor Changes\n\n- A new rule.\n\n## 1.1.0\n\n### Patch Changes\n\n- A fix.\n'

const pkg = (overrides: Partial<ReleasePackage> = {}): ReleasePackage => ({
  name: '@santi020k/pawl',
  version: '1.2.0',
  dir: 'packages/pawl',
  changelog,
  ...overrides
})

const source = (overrides: Partial<SourceInput> = {}): SourceInput => ({
  branch: 'release/v1.2.0',
  packages: [pkg()],
  pendingChangesets: [],
  npmState: (): NpmState => 'unpublished',
  tagExists: () => false,
  ...overrides
})

describe('releaseBranchVersion', () => {
  it('reads the version from a release branch', () => {
    assert.equal(releaseBranchVersion('release/v1.2.0'), '1.2.0')
    assert.equal(releaseBranchVersion('release/v1.2.0-beta.1'), '1.2.0-beta.1')
  })

  it('refuses any other branch name', () => {
    for (const branch of ['main', 'release/1.2.0', 'release/v1.2', 'release/v1.2.0+build', 'feature/release/v1.2.0']) {
      assert.equal(releaseBranchVersion(branch), undefined, branch)
    }
  })
})

describe('changelogSection', () => {
  it('returns one version, without its neighbours', () => {
    assert.equal(changelogSection(changelog, '1.2.0'), '### Minor Changes\n\n- A new rule.')
    assert.equal(changelogSection(changelog, '1.1.0'), '### Patch Changes\n\n- A fix.')
  })

  it('is undefined for a version the changelog does not have', () => {
    assert.equal(changelogSection(changelog, '1.2'), undefined)
    assert.equal(changelogSection('', '1.2.0'), undefined)
  })

  it('is empty for a version Changesets bumped without a change of its own', () => {
    assert.equal(changelogSection('# pkg\n\n## 1.2.0\n\n## 1.1.0\n\n- A fix.\n', '1.2.0'), '')
  })
})

describe('npmStateFrom', () => {
  it('tells a published version from a missing one', () => {
    assert.equal(npmStateFrom(0, '["1.1.0", "1.2.0"]', '', '1.2.0'), 'published')
    assert.equal(npmStateFrom(0, '["1.1.0"]', '', '1.2.0'), 'unpublished')
    assert.equal(npmStateFrom(0, '["1.2.0"]', '', '1.2.0'), 'published')
  })

  it('tells a package npm has never seen', () => {
    assert.equal(npmStateFrom(1, '', 'npm error code E404\nnpm error 404 Not Found', '1.2.0'), 'unknown-package')
    assert.equal(npmStateFrom(1, '{"error":{"code":"E404"}}', '', '1.2.0'), 'unknown-package')
  })

  it('throws on any other failure, so a network error never reads as unpublished', () => {
    assert.throws(() => npmStateFrom(1, '', 'npm error code ENOTFOUND', '1.2.0'), /ENOTFOUND/)
    assert.throws(() => npmStateFrom(null, '', '', '1.2.0'))
    assert.throws(() => npmStateFrom(0, '"1.2.0"', '', '1.2.0'), /did not list the versions/)
  })
})

describe('contentProblems', () => {
  it('accepts a prepared release, even when one package has no change of its own', () => {
    const policy = pkg({ name: '@santi020k/pawl-policy', changelog: '# policy\n\n## 1.2.0\n' })
    assert.deepEqual(contentProblems([pkg(), policy], '1.2.0', []), [])
  })

  it('refuses a commit that carries unreleased work on top of a version', () => {
    assert.match(contentProblems([pkg()], '1.2.0', ['calm-dogs-run.md']).join('\n'), /still pending/)
  })

  it('refuses packages that do not share the version', () => {
    assert.match(contentProblems([pkg({ version: '1.1.0' })], '1.2.0', []).join('\n'), /is at 1\.1\.0/)
  })
})

describe('sourceProblems', () => {
  it('accepts a prepared release branch', () => {
    assert.deepEqual(sourceProblems(source()), [])
  })

  it('accepts the first release of a package npm has never seen', () => {
    assert.deepEqual(sourceProblems(source({ npmState: () => 'unknown-package' })), [])
  })

  it('refuses a branch that is not a release branch', () => {
    assert.match(sourceProblems(source({ branch: 'feature/new-rule' })).join('\n'), /not a release branch/)
  })

  it('refuses a package whose version is not the branch version', () => {
    const problems = sourceProblems(
      source({ packages: [pkg(), pkg({ name: '@santi020k/pawl-policy', version: '1.1.0' })] })
    )
    assert.equal(problems.length, 1)
    assert.match(problems.join('\n'), /pawl-policy is at 1\.1\.0, but the release is 1\.2\.0/)
  })

  it('refuses a missing changelog entry', () => {
    assert.match(sourceProblems(source({ packages: [pkg({ changelog: '' })] })).join('\n'), /no entry for 1\.2\.0/)
  })

  it('refuses pending changesets', () => {
    assert.match(sourceProblems(source({ pendingChangesets: ['calm-dogs-run.md'] })).join('\n'), /calm-dogs-run\.md/)
  })

  it('refuses a version that is already published or tagged', () => {
    assert.match(sourceProblems(source({ npmState: () => 'published' })).join('\n'), /already on npm/)
    assert.match(
      sourceProblems(source({ tagExists: tag => tag === 'v1.2.0' })).join('\n'),
      /tag v1\.2\.0 already exists/
    )
  })

  it('refuses a repository with nothing to publish', () => {
    assert.match(sourceProblems(source({ packages: [] })).join('\n'), /No publishable package/)
  })

  it('reports every problem at once', () => {
    assert.equal(
      sourceProblems(source({ pendingChangesets: ['a.md'], npmState: () => 'published', tagExists: () => true }))
        .length,
      3
    )
  })
})

describe('versionChanges', () => {
  it('accepts unchanged versions and packages the base does not have', () => {
    assert.deepEqual(
      versionChanges([pkg()], () => '1.2.0'),
      []
    )
    assert.deepEqual(
      versionChanges([pkg()], () => undefined),
      []
    )
  })

  it('refuses a version that moved away from the base', () => {
    assert.match(versionChanges([pkg()], () => '1.1.0').join('\n'), /goes from 1\.1\.0 to 1\.2\.0/)
  })
})

describe('firstPublishProblem', () => {
  it('is silent when npm knows every package', () => {
    assert.equal(firstPublishProblem([]), undefined)
  })

  it('names the packages to publish by hand first', () => {
    assert.match(firstPublishProblem(['@santi020k/pawl']) ?? '', /@santi020k\/pawl is not on npm yet/)
    assert.match(firstPublishProblem(['a', 'b']) ?? '', /a and b are not on npm yet/)
  })
})

describe('releaseNotes', () => {
  it('joins each package entry under its own heading', () => {
    const notes = releaseNotes([pkg(), pkg({ name: '@santi020k/pawl-policy', changelog: '' })])
    assert.equal(
      notes,
      '## @santi020k/pawl@1.2.0\n\n### Minor Changes\n\n- A new rule.\n\n## @santi020k/pawl-policy@1.2.0\n\nNo changes recorded.'
    )
  })
})

const ruleState = (overrides: Partial<RuleState> = {}): RuleState => ({
  kind: 'catalog',
  aliases: [],
  level: 'off',
  strict: 'off',
  ...overrides
})

const standard = (
  rules: Readonly<Record<string, RuleState>>,
  packs: readonly string[] = ['react'],
  packStates: ReadonlyMap<string, PackState> = new Map()
): Standard => ({
  rules: new Map(Object.entries(rules)),
  packs,
  packStates
})

const baseRules: Readonly<Record<string, RuleState>> = {
  'no-console': ruleState({ level: 'warn', strict: 'warn' }),
  'no-unused-vars': ruleState({ level: 'error', strict: 'error', aliases: ['@typescript-eslint/no-unused-vars'] }),
  // A nursery rule: on only under strict.
  'no-floating-promises': ruleState({ strict: 'warn' }),
  'pawl/hidden-characters': ruleState({ kind: 'own', level: 'error', strict: 'error' }),
  'pawl/zod': ruleState({ kind: 'guard', level: 'error', strict: 'error' })
}

const baseStandard = standard(baseRules)

/** The base rules with some replaced or added, and without those named in `drop`. */
const changedRules = (
  changes: Readonly<Record<string, RuleState>>,
  drop: readonly string[] = []
): Record<string, RuleState> =>
  Object.fromEntries(Object.entries({ ...baseRules, ...changes }).filter(([name]) => !drop.includes(name)))

describe('compareVersions', () => {
  it('orders versions as semantic versioning does, with or without a v', () => {
    assert.ok(compareVersions('0.9.0', '0.10.0') < 0)
    assert.ok(compareVersions('v1.0.0', '0.99.99') > 0)
    assert.equal(compareVersions('v1.2.3', '1.2.3'), 0)
    assert.ok(compareVersions('1.0.0-beta.2', '1.0.0') < 0)
    assert.ok(compareVersions('1.0.0-beta.2', '1.0.0-beta.10') < 0)
  })

  it('refuses what is not a version', () => {
    assert.throws(() => compareVersions('1.2', '1.2.0'), /"1\.2" is not a version/)
  })
})

describe('releaseVersion', () => {
  it('is the version of the release branch a change goes into', () => {
    assert.equal(releaseVersion('0.7.0', 'release/v0.8.0'), '0.8.0')
  })

  it('is the version in package.json for any other branch, or none', () => {
    assert.equal(releaseVersion('0.7.0', 'main'), '0.7.0')
    assert.equal(releaseVersion('0.7.0', undefined), '0.7.0')
  })
})

describe('contractBase', () => {
  const tags = ['v0.5.0', 'v0.6.0', 'v1.0.0-beta.1', 'nightly', '']

  it('is the newest release tag before the version', () => {
    assert.deepEqual(contractBase(tags, [], '0.7.0'), { ref: 'v0.6.0', version: '0.6.0', branch: false })
    assert.deepEqual(contractBase(tags, [], '0.6.5')?.ref, 'v0.6.0')
  })

  it('is a release branch whose version has no tag yet', () => {
    const release = contractBase([], ['release/v0.7.0'], '0.8.0')
    assert.deepEqual(release, { ref: 'release/v0.7.0', version: '0.7.0', branch: true })
    assert.equal(contractBase(['v0.6.0'], ['origin/release/v0.7.0'], '0.8.0')?.ref, 'origin/release/v0.7.0')
  })

  it('takes the tag over the branch of the same version, and a local branch over its copy on origin', () => {
    const branches = ['origin/release/v0.6.0', 'origin/release/v0.7.0', 'release/v0.7.0']
    assert.equal(contractBase(tags, branches, '0.7.0')?.ref, 'v0.6.0')
    assert.equal(contractBase(tags, branches, '0.8.0')?.ref, 'release/v0.7.0')
    assert.equal(contractBase(['v0.7.0', ...tags], branches, '0.8.0')?.ref, 'v0.7.0')
  })

  it('leaves out the version itself and what comes after it', () => {
    const branches = ['release/v0.8.0', 'release/v0.9.0', 'release/v0.8.0-beta.1', 'release/v0.5.0-merged']
    assert.equal(contractBase(['v0.6.0', 'v0.7.0', 'v0.8.0'], branches, '0.8.0')?.ref, 'v0.7.0')
    assert.equal(contractBase(['v0.6.0'], branches, '0.8.0')?.ref, 'v0.6.0')
  })

  it('takes the release at the version too when asked, for a change that goes into no release branch', () => {
    assert.equal(contractBase(['v0.6.0', 'v0.7.0'], [], '0.7.0', true)?.ref, 'v0.7.0')
    assert.equal(contractBase(['v0.6.0'], ['origin/release/v0.7.0'], '0.7.0', true)?.ref, 'origin/release/v0.7.0')
    assert.equal(contractBase(['v0.6.0'], [], '0.7.0', true)?.ref, 'v0.6.0')
  })

  it('skips prereleases, and is undefined without a release before the version', () => {
    assert.equal(contractBase(tags, [], '1.0.0')?.ref, 'v0.6.0')
    assert.equal(contractBase(['v1.0.0'], [], '1.0.0-rc.1'), undefined)
    assert.equal(contractBase([], [], '0.8.0'), undefined)
    assert.equal(contractBase(['v0.9.0'], ['release/v0.8.0'], '0.8.0'), undefined)
  })
})

describe('breakingAllowed', () => {
  it('allows a new major version from 1.0 on', () => {
    assert.equal(breakingAllowed('1.4.2', '2.0.0'), true)
    assert.equal(breakingAllowed('2.3.0', '3.0.0-beta.1'), true)
  })

  it('refuses every release up to and through 1.0', () => {
    assert.equal(breakingAllowed('0.7.0', '0.8.0'), false)
    assert.equal(breakingAllowed('0.8.0', '0.9.0'), false)
    assert.equal(breakingAllowed('0.9.0', '1.0.0'), false)
  })

  it('refuses a minor or patch release', () => {
    assert.equal(breakingAllowed('1.4.0', '1.5.0'), false)
    assert.equal(breakingAllowed('2.0.0', '2.0.1'), false)
  })
})

describe('standardChanges', () => {
  it('accepts the same standard, a lower level and a new pack', () => {
    assert.deepEqual(standardChanges(baseStandard, baseStandard), { problems: [], notes: [] })
    const looser = standard(changedRules({ 'no-console': ruleState({ level: 'off', strict: 'warn' }) }), [
      'react',
      'vue'
    ])
    assert.deepEqual(standardChanges(baseStandard, looser), { problems: [], notes: [] })
  })

  it('accepts a new rule that starts off, and a rename that keeps the old name as an alias', () => {
    const head = standard(
      changedRules(
        { 'no-new': ruleState(), 'no-log': ruleState({ level: 'warn', strict: 'warn', aliases: ['no-console'] }) },
        ['no-console']
      )
    )
    assert.deepEqual(standardChanges(baseStandard, head), { problems: [], notes: [] })
  })

  it('refuses a rule that rises in the standard', () => {
    const head = standard(changedRules({ 'no-console': ruleState({ level: 'error', strict: 'warn' }) }))
    assert.deepEqual(standardChanges(baseStandard, head).problems, [
      '"no-console" goes from warn to error in the standard. A stricter level waits for a major release.'
    ])
  })

  it('refuses a rule that rises only under strict, as a nursery rule does', () => {
    const head = standard(changedRules({ 'no-floating-promises': ruleState({ strict: 'error' }) }))
    assert.deepEqual(standardChanges(baseStandard, head).problems, [
      '"no-floating-promises" goes from warn to error under strict: true. A stricter level waits for a major release.'
    ])
  })

  it('follows a renamed rule to its old level', () => {
    const head = standard(
      changedRules({ 'no-log': ruleState({ level: 'error', strict: 'error', aliases: ['no-console'] }) }, [
        'no-console'
      ])
    )
    assert.deepEqual(standardChanges(baseStandard, head).problems, [
      '"no-log" (was "no-console") goes from warn to error in the standard. A stricter level waits for a major release.',
      '"no-log" (was "no-console") goes from warn to error under strict: true. A stricter level waits for a major release.'
    ])
  })

  it('refuses a new rule that is on, in the standard or only under strict, as a nursery rule is', () => {
    const head = standard({
      ...baseRules,
      'no-new': ruleState({ level: 'warn', strict: 'warn' }),
      'no-nursery': ruleState({ strict: 'warn' }),
      'pawl/new-scan': ruleState({ kind: 'own', level: 'error', strict: 'error' })
    })
    assert.deepEqual(standardChanges(baseStandard, head).problems, [
      '"no-new" is new and at warn in the standard. A new rule starts off until a major release.',
      '"no-new" is new and at warn under strict: true. A new rule starts off until a major release.',
      '"no-nursery" is new and at warn under strict: true. A new rule starts off until a major release.',
      '"pawl/new-scan" is new and at error in the standard. A new rule starts off until a major release.',
      '"pawl/new-scan" is new and at error under strict: true. A new rule starts off until a major release.'
    ])
  })

  it('notes a new guard, and refuses a guard that rises or is no longer opt-in', () => {
    const head = standard(
      changedRules({ 'pawl/openai': ruleState({ kind: 'guard', level: 'error', strict: 'error' }) })
    )
    const changes = standardChanges(baseStandard, head)
    assert.deepEqual(changes.problems, [])
    assert.match(changes.notes.join('\n'), /"pawl\/openai" is a new guard, at error/)
    const optIn = standard({ 'pawl/opt-in': ruleState({ kind: 'guard' }) })
    const onByDefault = standard({ 'pawl/opt-in': ruleState({ kind: 'guard', level: 'warn', strict: 'warn' }) })
    assert.match(standardChanges(optIn, onByDefault).problems.join('\n'), /"pawl\/opt-in" goes from off to warn/)
  })

  it('refuses a rule name, an alias or a pack that is gone', () => {
    const head = standard(
      changedRules({ 'no-unused-vars': ruleState({ level: 'error', strict: 'error' }) }, ['pawl/hidden-characters']),
      []
    )
    assert.deepEqual(standardChanges(baseStandard, head).problems, [
      'The rule name "@typescript-eslint/no-unused-vars" is gone, so a policy that names it breaks. A rule that is renamed keeps its old name as an alias.',
      'The rule name "pawl/hidden-characters" is gone, so a policy that names it breaks. A rule that is renamed keeps its old name as an alias.',
      'The pack "react" is gone, so a policy that names it under "packs" breaks.'
    ])
  })
})

const policyPackage = (overrides: Partial<PolicyPackage> = {}): PolicyPackage => ({
  levels: new Map([
    ['no-console', 'warn'],
    ['no-debugger', 'error'],
    ['func-style', 'off']
  ]),
  overrides: [{ files: ['scripts/**'], rules: { 'no-console': 'off' } }],
  locked: ['no-debugger'],
  ...overrides
})

describe('policyPackageChanges', () => {
  it('accepts the same policy, a lower level, a looser override and a lock taken off', () => {
    assert.deepEqual(policyPackageChanges(policyPackage(), policyPackage()), [])
    const looser = policyPackage({
      levels: new Map([
        ['no-console', 'off'],
        ['no-debugger', 'warn'],
        ['func-style', 'off']
      ]),
      overrides: [{ files: ['scripts/**', 'bin/**'], rules: { 'no-console': 'off' } }],
      locked: []
    })
    assert.deepEqual(policyPackageChanges(policyPackage(), looser), [])
  })

  it('refuses a rule it turns on or raises', () => {
    const head = policyPackage({
      levels: new Map([
        ['no-console', 'error'],
        ['no-debugger', 'error'],
        ['func-style', 'warn'],
        ['no-alert', 'warn']
      ])
    })
    assert.deepEqual(policyPackageChanges(policyPackage(), head), [
      '@santi020k/pawl-policy takes "no-console" from warn to error.',
      '@santi020k/pawl-policy takes "func-style" from off to warn.',
      '@santi020k/pawl-policy takes "no-alert" from off to warn.'
    ])
  })

  it('refuses an override that raises a rule, or that goes and leaves its files a higher level', () => {
    const raised = policyPackage({ overrides: [{ files: ['scripts/**'], rules: { 'no-console': 'error' } }] })
    assert.deepEqual(policyPackageChanges(policyPackage(), raised), [
      '@santi020k/pawl-policy takes "no-console" from off to error for scripts/**.'
    ])
    assert.deepEqual(policyPackageChanges(policyPackage(), policyPackage({ overrides: [] })), [
      '@santi020k/pawl-policy no longer sets "no-console" to off for scripts/**, so those files get warn.'
    ])
  })

  it('refuses a new lock', () => {
    assert.deepEqual(policyPackageChanges(policyPackage(), policyPackage({ locked: ['no-debugger', 'no-console'] })), [
      '@santi020k/pawl-policy locks "no-console", so a repo that extends it can no longer loosen it.'
    ])
  })
})

/** An api.md as scripts/build-api.ts writes it. */
const apiDocument = (
  exports: Readonly<Record<string, string>>,
  types: Readonly<Record<string, string>> = {},
  internal = '- `src/x.ts`: `hidden`'
): string => {
  const section = (entries: Readonly<Record<string, string>>): string =>
    Object.entries(entries)
      .map(([heading, declaration]) => `### ${heading}\n\nFrom \`src/index.ts\`.\n\n\`\`\`ts\n${declaration}\n\`\`\``)
      .join('\n\n')
  return [
    '# @santi020k/pawl public API',
    '',
    '## Exports',
    '',
    section(exports),
    '',
    '## Types the exports refer to',
    '',
    section(types),
    '',
    '## `@santi020k/pawl/internal`',
    '',
    internal,
    ''
  ].join('\n')
}

const baseExports: Readonly<Record<string, string>> = {
  '`check`': 'export declare const check: (options: CheckOptions) => Promise<CheckResult>;',
  '`Policy` (type)': 'export interface Policy {\n    strict: boolean;\n}',
  '`VERSION`': 'export declare const VERSION: string;'
}

const baseTypes: Readonly<Record<string, string>> = {
  '`CheckOptions`': 'interface CheckOptions {\n    root: string;\n}'
}

const baseApi = apiDocument(baseExports, baseTypes)

describe('apiChanges', () => {
  it('accepts the same API and a new export', () => {
    assert.deepEqual(apiChanges(baseApi, baseApi), { problems: [], notes: [] })
    const added = apiDocument({ ...baseExports, '`fix`': 'export declare const fix: () => Promise<void>;' }, baseTypes)
    assert.deepEqual(apiChanges(baseApi, added), { problems: [], notes: [] })
  })

  it('refuses an export that is gone, or a value that is now a type only', () => {
    const { '`VERSION`': version = '', ...kept } = baseExports
    const head = apiDocument({ ...kept, '`VERSION` (type)': version }, baseTypes)
    const base = apiDocument({ ...baseExports, '`gone`': 'export declare const gone: 1;' }, baseTypes)
    assert.deepEqual(apiChanges(base, head).problems, [
      '"VERSION" is now exported as a type only, so code that uses its value breaks.',
      'The export "gone" of @santi020k/pawl is gone.'
    ])
  })

  it('notes a declaration that changed, of an export or of a type the exports refer to', () => {
    const head = apiDocument(
      {
        ...baseExports,
        '`check`': 'export declare const check: (options: CheckOptions, extra?: boolean) => Promise<CheckResult>;'
      },
      { '`CheckOptions`': 'interface CheckOptions {\n    root: string;\n    files?: string[];\n}' }
    )
    const changes = apiChanges(baseApi, head)
    assert.deepEqual(changes.problems, [])
    assert.deepEqual(changes.notes, [
      'The declaration of "check" changed. Check that it still takes what it took and gives what it gave.',
      '"CheckOptions", a type the exports refer to, changed. Check that it still takes what it took.'
    ])
  })

  it('reads only the stable entry: a type it refers to and an internal name may go', () => {
    assert.deepEqual(apiChanges(baseApi, apiDocument(baseExports, {}, '')), { problems: [], notes: [] })
  })
})

const configSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    extends: { anyOf: [{ type: 'string' }, { $ref: '#' }] },
    engine: { type: 'string', enum: ['auto', 'biome', 'oxlint', 'eslint'] },
    style: {
      type: 'object',
      properties: { indent: { enum: [2, 4, 'tab'] }, quotes: { type: 'string', enum: ['single', 'double'] } }
    },
    rules: { type: 'object', additionalProperties: { type: 'string', enum: ['off', 'warn', 'error'] } },
    overrides: {
      type: 'array',
      items: {
        type: 'object',
        required: ['files'],
        properties: { files: { type: 'array', items: { type: 'string' } }, rules: { type: 'object' } }
      }
    }
  }
}

/** The config schema with one part replaced. */
const withProperty = (name: string, value: unknown): unknown => ({
  ...configSchema,
  properties: { ...configSchema.properties, [name]: value }
})

describe('schemaChanges', () => {
  it('accepts the same schema, a new key, a new value and a list of values that is gone', () => {
    assert.deepEqual(schemaChanges('pawl.config.schema.json', configSchema, configSchema), [])
    assert.deepEqual(schemaChanges('pawl.config.schema.json', configSchema, withProperty('maxWarnings', {})), [])
    const more = withProperty('engine', { type: 'string', enum: ['auto', 'biome', 'oxlint', 'eslint', 'next'] })
    assert.deepEqual(schemaChanges('pawl.config.schema.json', configSchema, more), [])
    assert.deepEqual(schemaChanges('pawl.config.schema.json', configSchema, withProperty('engine', {})), [])
  })

  it('refuses a key that is gone, at any depth', () => {
    const { indent: _indent, ...styleKeys } = configSchema.properties.style.properties
    const head = withProperty('style', { type: 'object', properties: styleKeys })
    assert.deepEqual(schemaChanges('pawl.config.schema.json', configSchema, head), [
      'pawl.config.schema.json: the key "style.indent" is gone.'
    ])
    const items = withProperty('overrides', {
      type: 'array',
      items: { type: 'object', required: ['files'], properties: { files: { type: 'array' } } }
    })
    assert.deepEqual(schemaChanges('pawl.config.schema.json', configSchema, items), [
      'pawl.config.schema.json: the key "overrides[].rules" is gone.'
    ])
  })

  it('refuses a value that is gone, in a key, a map or a choice', () => {
    const head = {
      ...configSchema,
      properties: {
        ...configSchema.properties,
        engine: { anyOf: [{ enum: ['auto', 'biome'] }, { enum: ['eslint'] }] },
        style: { type: 'object', properties: { indent: { enum: [2, 'tab'] }, quotes: { enum: ['single', 'double'] } } },
        rules: { type: 'object', additionalProperties: { enum: ['off', 'error'] } }
      }
    }
    assert.deepEqual(schemaChanges('pawl.config.schema.json', configSchema, head), [
      'pawl.config.schema.json: "engine" no longer takes "oxlint".',
      'pawl.config.schema.json: "style.indent" no longer takes 4.',
      'pawl.config.schema.json: "rules.*" no longer takes "warn".'
    ])
  })

  it('refuses a key that is now required', () => {
    const head = withProperty('overrides', {
      type: 'array',
      items: {
        type: 'object',
        required: ['files', 'rules'],
        properties: { files: { type: 'array', items: { type: 'string' } }, rules: { type: 'object' } }
      }
    })
    assert.deepEqual(schemaChanges('pawl.config.schema.json', configSchema, head), [
      'pawl.config.schema.json: "overrides[].rules" is now required.'
    ])
    const newObject = withProperty('detect', { type: 'object', required: ['enabled'], properties: { enabled: {} } })
    assert.deepEqual(schemaChanges('pawl.config.schema.json', configSchema, newObject), [])
  })

  it('reads the keys of a map of objects, as the baseline has them', () => {
    const baseline = (tests: Readonly<Record<string, unknown>>): unknown => ({
      type: 'object',
      required: ['version'],
      properties: {
        version: { enum: [1] },
        tests: { type: 'object', additionalProperties: { type: 'object', properties: tests } }
      }
    })
    const counts = { assertions: { type: 'integer' }, skipped: { type: 'integer' } }
    assert.deepEqual(schemaChanges('pawl.baseline.schema.json', baseline(counts), baseline(counts)), [])
    assert.deepEqual(
      schemaChanges('pawl.baseline.schema.json', baseline(counts), baseline({ assertions: { type: 'integer' } })),
      ['pawl.baseline.schema.json: the key "tests.*.skipped" is gone.']
    )
  })
})

describe('schemaChanges, closed objects and types', () => {
  it('refuses an object it closes to keys it does not name, but not a new one', () => {
    const closed = withProperty('style', { ...configSchema.properties.style, additionalProperties: false })
    assert.deepEqual(schemaChanges('pawl.config.schema.json', configSchema, closed), [
      'pawl.config.schema.json: "style" no longer takes keys it does not name.'
    ])
    const fresh = withProperty('detect', { type: 'object', additionalProperties: false, properties: {} })
    assert.deepEqual(schemaChanges('pawl.config.schema.json', configSchema, fresh), [])
  })

  it('refuses a type a place no longer takes, and accepts one it widens', () => {
    const narrowed = withProperty('overrides', {
      type: 'array',
      items: {
        type: 'object',
        required: ['files'],
        properties: { files: { type: 'string' }, rules: { type: 'object' } }
      }
    })
    assert.deepEqual(schemaChanges('pawl.config.schema.json', configSchema, narrowed), [
      'pawl.config.schema.json: "overrides[].files" no longer takes a value of type array.'
    ])
    const widened = withProperty('engine', { type: ['string', 'boolean'], enum: ['auto', 'biome', 'oxlint', 'eslint'] })
    assert.deepEqual(schemaChanges('pawl.config.schema.json', configSchema, widened), [])
    const whole = { type: 'object', properties: { lineWidth: { type: 'integer' } } }
    const number = { type: 'object', properties: { lineWidth: { type: 'number' } } }
    assert.deepEqual(schemaChanges('pawl.config.schema.json', whole, number), [])
    assert.equal(schemaChanges('pawl.config.schema.json', number, whole).length, 1)
  })

  it('reads the types of a choice together, and leaves a place that takes any type to the other checks', () => {
    const choice = withProperty('engine', { anyOf: [{ type: 'string' }, { type: 'boolean' }] })
    assert.deepEqual(schemaChanges('pawl.config.schema.json', choice, withProperty('engine', { type: 'string' })), [
      'pawl.config.schema.json: "engine" no longer takes a value of type boolean.'
    ])
    // `extends` has a branch that is a $ref, so it takes any type.
    assert.deepEqual(
      schemaChanges('pawl.config.schema.json', configSchema, withProperty('extends', { type: 'string' })),
      []
    )
  })
})

describe('peerChanges', () => {
  const peers = (ranges: Readonly<Record<string, string>>): ReadonlyMap<string, ReadonlyMap<string, string>> =>
    new Map([['@santi020k/pawl', new Map(Object.entries(ranges))]])
  const base = peers({
    eslint: '>=9.35.0',
    'eslint-plugin-vue': '>=10.0.0',
    '@biomejs/biome': '2.6.8',
    oxlint: '>=1.94.0'
  })

  it('accepts the same floors, a lower one, a new peer and a peer that is gone', () => {
    assert.deepEqual(peerChanges(base, base), [])
    assert.deepEqual(peerChanges(base, peers({ eslint: '>=9.0.0', prettier: '>=3.0.0' })), [])
  })

  it('refuses a floor that rises, and a range it cannot read', () => {
    assert.deepEqual(peerChanges(base, peers({ eslint: '>=9.40.0', 'eslint-plugin-vue': '>10.0.0' })), [
      '@santi020k/pawl raises the oldest eslint it works with from 9.35.0 to 9.40.0. A floor rises only in a major release, or as the fix of a floor that never worked.',
      '@santi020k/pawl changes its range for eslint-plugin-vue from ">=10.0.0" to ">10.0.0", which this check cannot compare. Write it as >=<version>.'
    ])
  })

  it('lets a minor release move the pins of Biome and Oxlint', () => {
    assert.deepEqual(peerChanges(base, peers({ '@biomejs/biome': '2.7.0', oxlint: '>=1.99.0' })), [])
  })
})

const packState = (overrides: Partial<PackState> = {}): PackState => ({
  plugin: 'eslint-plugin-vue',
  range: '>=10.0.0',
  auto: undefined,
  when: ['vue'],
  preset: 'configs.flat/recommended',
  morePresets: [],
  rules: { 'vue/no-v-html': 'warn', 'vue/require-default-prop': 'off', 'vue/no-mutating-props': 'error' },
  ...overrides
})

const packs = (states: Readonly<Record<string, PackState>>): ReadonlyMap<string, PackState> =>
  new Map(Object.entries(states))

describe('packChanges', () => {
  const base = packs({
    vue: packState(),
    typescript: packState({ plugin: 'typescript-eslint', auto: 'linter-ts', when: [] })
  })

  it('accepts the same packs, a lower level, a trigger or preset taken away and a lower floor', () => {
    assert.deepEqual(packChanges(base, base), { problems: [], notes: [] })
    const looser = packs({
      vue: packState({ when: [], range: '>=9.0.0', rules: { ...packState().rules, 'vue/no-mutating-props': 'warn' } }),
      typescript: packState({ plugin: 'typescript-eslint', auto: undefined, when: [] })
    })
    assert.deepEqual(packChanges(base, looser), { problems: [], notes: [] })
  })

  it('refuses a pack that turns on in more places: by itself, further, or by a new trigger', () => {
    const head = packs({
      vue: packState({ auto: 'linter-ts', when: ['vue', 'nuxt'] }),
      typescript: packState({ plugin: 'typescript-eslint', auto: 'linter', when: [] })
    })
    assert.deepEqual(packChanges(base, head).problems, [
      'The vue pack now turns on by itself (auto: linter-ts).',
      'The vue pack now turns on where a project depends on nuxt and has eslint-plugin-vue installed.',
      'The typescript pack now turns on by itself (auto: linter).'
    ])
  })

  it('refuses a pack that turns more on: a preset laid over, a level raised, a level it stops setting', () => {
    const { 'vue/require-default-prop': _off, ...kept } = packState().rules
    const head = packs({
      ...Object.fromEntries(base),
      vue: packState({
        morePresets: ['configs.flat/strongly-recommended'],
        rules: { ...kept, 'vue/no-v-html': 'error' }
      })
    })
    assert.deepEqual(packChanges(base, head).problems, [
      'The vue pack lays configs.flat/strongly-recommended of eslint-plugin-vue over its preset.',
      'The vue pack takes "vue/no-v-html" from warn to error.',
      'The vue pack no longer sets "vue/require-default-prop" to off, so eslint-plugin-vue\'s preset decides its level.'
    ])
  })

  it('notes another first preset and a new level, which only the plugin can tell', () => {
    const head = packs({
      ...Object.fromEntries(base),
      vue: packState({ preset: 'configs.flat/essential', rules: { ...packState().rules, 'vue/html-indent': 'warn' } })
    })
    const changes = packChanges(base, head)
    assert.deepEqual(changes.problems, [])
    assert.equal(changes.notes.length, 2)
  })

  it('refuses a raised plugin floor', () => {
    const head = packs({ ...Object.fromEntries(base), vue: packState({ range: '>=10.2.0' }) })
    assert.deepEqual(packChanges(base, head).problems, [
      'The vue pack raises the oldest eslint-plugin-vue it works with from 10.0.0 to 10.2.0.'
    ])
  })

  it('accepts a new pack that waits to be named or detected, and refuses one that turns on by itself', () => {
    const named = packChanges(base, packs({ ...Object.fromEntries(base), svelte: packState({ when: [] }) }))
    assert.deepEqual(named, { problems: [], notes: [] })
    const detected = packChanges(base, packs({ ...Object.fromEntries(base), svelte: packState({ when: ['svelte'] }) }))
    assert.deepEqual(detected.problems, [])
    assert.match(detected.notes.join('\n'), /The svelte pack is new\. It turns on where a project depends on svelte/)
    const automatic = packChanges(base, packs({ ...Object.fromEntries(base), svelte: packState({ auto: 'linter' }) }))
    assert.match(automatic.problems.join('\n'), /The svelte pack is new and turns on by itself \(auto: linter\)/)
  })
})

describe('workflowCommand', () => {
  it('makes a line GitHub Actions shows as an annotation, with what would end the command escaped', () => {
    assert.equal(workflowCommand('notice', 'A note.'), '::notice title=Release contract::A note.')
    // cspell:disable-next-line -- %0A is an escaped newline
    assert.equal(workflowCommand('error', '100% wrong\nnow'), '::error title=Release contract::100%25 wrong%0Anow')
  })
})

describe('reportVersionChanges', () => {
  it('accepts the same version, and a base that had none', () => {
    assert.deepEqual(reportVersionChanges(1, 1), [])
    assert.deepEqual(reportVersionChanges(undefined, 1), [])
  })

  it('refuses a new version, or one that is gone', () => {
    assert.match(reportVersionChanges(1, 2).join('\n'), /goes from reportVersion 1 to 2/)
    assert.match(reportVersionChanges(1, undefined).join('\n'), /CHECK_REPORT_VERSION is gone/)
  })
})

describe('rangeFloor', () => {
  it('reads the oldest version a range allows', () => {
    assert.equal(rangeFloor('>=22.18.0'), '22.18.0')
    assert.equal(rangeFloor('>= 22'), '22.0.0')
    assert.equal(rangeFloor('^20.19.0 || >=22.12.0'), '20.19.0')
    assert.equal(rangeFloor('>=22.18.0 <25'), '22.18.0')
    assert.equal(rangeFloor('*'), '0.0.0')
  })

  it('is undefined for a range it cannot read', () => {
    assert.equal(rangeFloor('>22'), undefined)
    assert.equal(rangeFloor('22.x'), undefined)
    assert.equal(rangeFloor('>=22.18.0 || lts'), undefined)
  })
})

describe('nodeChanges', () => {
  const base = new Map([
    ['@santi020k/pawl', '>=22.18.0'],
    ['@santi020k/pawl-policy', '>=22.18.0']
  ])

  it('accepts the same floor, a lower one, and a package the base did not have', () => {
    assert.deepEqual(nodeChanges(base, base), [])
    assert.deepEqual(nodeChanges(base, new Map([['@santi020k/pawl', '^20.19.0 || >=22.12.0']])), [])
    assert.deepEqual(nodeChanges(base, new Map([['@santi020k/new', '>=24.0.0']])), [])
  })

  it('refuses a raised floor, even within a line', () => {
    assert.deepEqual(nodeChanges(base, new Map([['@santi020k/pawl', '>=24.0.0']])), [
      '@santi020k/pawl raises its Node.js floor from 22.18.0 to 24.0.0. Dropping a Node.js version waits for a major release.'
    ])
    assert.equal(nodeChanges(base, new Map([['@santi020k/pawl-policy', '>=22.19.0']])).length, 1)
  })

  it('refuses a range it cannot compare', () => {
    assert.match(nodeChanges(base, new Map([['@santi020k/pawl', '>22']])).join('\n'), /cannot compare/)
  })
})

const cli = (overrides: Partial<Cli> = {}): Cli => ({
  commands: ['init', 'check', 'baseline'],
  flags: new Map([
    ['changed', { type: 'boolean', short: undefined }],
    ['since', { type: 'string', short: undefined }],
    ['yes', { type: 'boolean', short: 'y' }]
  ]),
  formats: ['pretty', 'json'],
  ...overrides
})

describe('cliChanges', () => {
  it('accepts the same CLI, and new commands, flags and formats', () => {
    assert.deepEqual(cliChanges(cli(), cli()), [])
    const more = cli({
      commands: ['init', 'check', 'baseline', 'upgrade'],
      flags: new Map([...cli().flags, ['verbose', { type: 'boolean', short: 'V' }]]),
      formats: ['pretty', 'json', 'sarif']
    })
    assert.deepEqual(cliChanges(cli(), more), [])
  })

  it('refuses a command, flag, one-letter flag or format that is gone, and a flag that takes another kind of value', () => {
    const head = cli({
      commands: ['init', 'check'],
      flags: new Map([
        ['changed', { type: 'string', short: undefined }],
        ['yes', { type: 'boolean', short: undefined }]
      ]),
      formats: ['pretty']
    })
    assert.deepEqual(cliChanges(cli(), head), [
      'The command "pawl baseline" is gone.',
      '--changed was a boolean flag and is now a string one.',
      'The flag --since is gone.',
      '-y no longer stands for --yes.',
      '--format json is gone.'
    ])
  })
})

const baseSubpaths: ReadonlyMap<string, readonly string[]> = new Map([
  ['@santi020k/pawl', ['.', './internal', './biome', './biome/react', './schema.json']],
  ['@santi020k/pawl-policy', ['.']]
])

describe('exportsChanges', () => {
  it('accepts the same subpaths, a new one, a package the head does not have, and ./internal gone', () => {
    assert.deepEqual(exportsChanges(baseSubpaths, baseSubpaths), [])
    const head = new Map([['@santi020k/pawl', ['.', './biome', './biome/react', './biome/vue', './schema.json']]])
    assert.deepEqual(exportsChanges(baseSubpaths, head), [])
  })

  it('refuses a subpath that is gone, such as a Biome preset or the package itself', () => {
    const head = new Map([
      ['@santi020k/pawl', ['.', './internal', './biome', './schema.json']],
      ['@santi020k/pawl-policy', ['./package.json']]
    ])
    assert.deepEqual(exportsChanges(baseSubpaths, head), [
      '@santi020k/pawl no longer exports "@santi020k/pawl/biome/react".',
      '@santi020k/pawl-policy no longer exports "@santi020k/pawl-policy".'
    ])
  })
})

const contractOf = (overrides: Partial<Contract> = {}): Contract => ({
  version: '0.7.0',
  standard: baseStandard,
  policyPackage: policyPackage(),
  api: baseApi,
  config: configSchema,
  baseline: undefined,
  reportVersion: 1,
  node: new Map([['@santi020k/pawl', '>=22.18.0']]),
  peers: new Map([['@santi020k/pawl', new Map([['eslint', '>=9.35.0']])]]),
  exports: baseSubpaths,
  cli: cli(),
  ...overrides
})

describe('contractChanges', () => {
  it('accepts a release that only adds', () => {
    const head = contractOf({
      version: '0.8.0',
      standard: standard(changedRules({ 'no-new': ruleState() })),
      baseline: { type: 'object', properties: { version: { enum: [1] } } },
      exports: new Map([
        ...baseSubpaths,
        ['@santi020k/pawl', ['.', './internal', './biome', './biome/react', './schema.json', './baseline.schema.json']]
      ]),
      cli: cli({ commands: ['init', 'check', 'baseline', 'upgrade'] })
    })
    assert.deepEqual(contractChanges(contractOf(), head), { problems: [], notes: [] })
  })

  it('lists every problem of every part at once', () => {
    const base = contractOf({ standard: standard(baseRules, ['react'], packs({ vue: packState() })) })
    const head = contractOf({
      standard: standard(
        changedRules({ 'no-console': ruleState({ level: 'error', strict: 'warn' }) }),
        ['react'],
        packs({ vue: packState({ auto: 'linter' }) })
      ),
      policyPackage: policyPackage({ locked: ['no-debugger', 'eqeqeq'] }),
      api: apiDocument({ '`check`': 'export declare const check: (options: CheckOptions) => Promise<CheckResult>;' }),
      config: withProperty('style', { type: 'object' }),
      reportVersion: 2,
      node: new Map([['@santi020k/pawl', '>=24.0.0']]),
      peers: new Map([['@santi020k/pawl', new Map([['eslint', '>=9.40.0']])]]),
      exports: new Map([['@santi020k/pawl', ['.']]]),
      cli: cli({ commands: ['init', 'check'] })
    })
    const { problems } = contractChanges(base, head)
    for (const expected of [
      /"no-console" goes from warn to error in the standard/,
      /The vue pack now turns on by itself/,
      /locks "eqeqeq"/,
      /The export "Policy" of @santi020k\/pawl is gone/,
      /the key "style.indent" is gone/,
      /no longer exports "@santi020k\/pawl\/biome"/,
      /reportVersion 1 to 2/,
      /floor from 22\.18\.0 to 24\.0\.0/,
      /oldest eslint it works with from 9\.35\.0 to 9\.40\.0/,
      /"pawl baseline" is gone/
    ]) {
      assert.match(problems.join('\n'), expected)
    }
  })

  it('compares the baseline schema once the base has one, and refuses it gone', () => {
    const schema = { type: 'object', properties: { version: { enum: [1] }, findings: {} } }
    assert.deepEqual(contractChanges(contractOf({ baseline: schema }), contractOf({ baseline: schema })).problems, [])
    assert.deepEqual(contractChanges(contractOf({ baseline: schema }), contractOf()).problems, [
      'packages/pawl/pawl.baseline.schema.json is gone.'
    ])
  })

  it('notes the parts a base too old cannot show, and refuses those the head lost', () => {
    const old = contractChanges(contractOf({ api: undefined, cli: undefined, policyPackage: undefined }), contractOf())
    assert.deepEqual(old.problems, [])
    assert.equal(old.notes.length, 2)
    const lost = contractChanges(contractOf(), contractOf({ api: undefined, cli: undefined }))
    assert.equal(lost.problems.length, 2)
  })
})

describe('the contract command', () => {
  it('finds nothing gone or stricter against the commit it runs on', () => {
    const script = fileURLToPath(new URL('release.ts', import.meta.url))
    const result = spawnSync(process.execPath, [script, 'contract', 'HEAD'], { encoding: 'utf8' })
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, /Nothing that \S+ promised is gone or stricter\./)
  })
})
