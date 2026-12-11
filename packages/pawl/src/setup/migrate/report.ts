/** What `pawl migrate` tells people: the lines it prints, and the report it writes. */

import { plural } from '../../utils/text.ts'
import type { MigratePlan } from './migration.ts'
import { rank } from './read.ts'

/** Use a longer delimiter when a path or an ESLint option contains backticks. */
const codeSpan = (value: string): string => {
  const runs = value.match(/`+/g)
  if (!runs) return `\`${value}\``
  const fence = '`'.repeat(1 + Math.max(...runs.map(run => run.length)))
  return `${fence} ${value} ${fence}`
}

export const reportFile = (plan: Omit<MigratePlan, 'actions'>, backup: string | undefined): string => {
  const list = (items: readonly string[]): string =>
    items.length > 0 ? items.map(item => `- ${codeSpan(item)}`).join('\n') : 'None.'
  const lines = [
    '# Migration to pawl',
    '',
    `Read from \`${plan.source}\`, comparing ${plural(plan.samples.length, 'file')}: ${plan.samples.map(codeSpan).join(', ')}.`,
    ...(backup
      ? ['', `The old config is kept as \`${backup}\`. Delete it, and this file, when you are happy with the result.`]
      : []),
    '',
    '## Summary',
    '',
    `- ${plural(plan.total, 'rule')} on in the old config.`,
    `- ${plan.same} already at the same level in the pawl standard and its packs.`,
    `- ${plan.changed.length} carried into the policy because the old level differs.`,
    `- ${plan.formatting.length} formatting rules, now done by the formatter.`,
    `- ${plan.importSorting.length} import ordering rules, now done by import sorting.`,
    `- ${plan.added.length} rules the pawl standard and its packs add. Their existing findings go into the baseline.`,
    '',
    ...(plan.effective
      ? [
          '## Compared by effect',
          '',
          `The old config scoped ${plan.effective.entries} entries to files. Pawl compared the resolved ESLint configuration for ${plural(plan.effective.samples, 'sample file')}, one of each kind in each of ${plural(plan.effective.folders, 'folder')}, before and after applying the proposed policy.`,
          '',
          '| What | Count |',
          '| --- | --- |',
          `| Rules that already match pawl for every sample: its standard, its packs, or the frameworks it detects in each folder | ${plan.effective.same} |`,
          `| Rules whose levels or options the policy keeps | ${plan.effective.carried} |`,
          `| Of those, set for the whole repo under \`rules\` | ${plan.effective.rootRules} |`,
          `| Overrides they need | ${plan.effective.overrides} |`,
          `| Exact overrides added where a broader one came out looser | ${plan.effective.fixes} |`,
          `| Formatting rules, now done by the formatter | ${plan.formatting.length} |`,
          `| Import ordering rules, now done by import sorting | ${plan.importSorting.length} |`,
          `| Rules pawl runs stricter than before for some sample | ${plan.effective.stricter.length} |`,
          `| Rules pawl does not run on some kind of file the old config ran them on | ${plan.effective.elsewhere.length} |`,
          '',
          'Unsampled files follow the generated policy for their folder and file type.',
          ''
        ]
      : []),
    ...(plan.effective?.differences.length
      ? [
          '## Sampled rule differences to review',
          '',
          'Each entry gives the target and the resolved ESLint setting after applying the proposed policy.',
          '',
          ...plan.effective.differences.map(
            ({ file, rule, wanted, actual }) =>
              `- ${codeSpan(file)} · ${codeSpan(rule)} · target ${codeSpan(JSON.stringify([wanted.level, ...wanted.options]))} · resolved ${codeSpan(JSON.stringify([actual.level, ...actual.options]))}`
          ),
          ''
        ]
      : []),
    ...(plan.effective?.elsewhere.length
      ? ['## Rules unavailable on some samples', '', list(plan.effective.elsewhere), '']
      : []),
    ...(plan.effective?.rejectedOptions.length
      ? ['## Rules whose options ESLint rejected', '', list(plan.effective.rejectedOptions), '']
      : []),
    ...(plan.effective?.adopted.length
      ? [
          '## Adopted from the standard',
          '',
          `With \`--adopt-standard\`, ${plural(plan.effective.adopted.length, 'rule')} take pawl's level instead of the old one: pawl runs them too, at another level, or the old config had them off. Review the sampled rule differences, unavailable rules and rejected options listed in this report.`,
          '',
          ...(() => {
            const reporting = plan.effective.adopted.filter(item => item.off).map(item => item.rule)
            const lowered = plan.effective.adopted.filter(item => rank(item.standard) < rank(item.old))

            return [
              ...(reporting.length > 0
                ? [
                    `${plural(reporting.length, 'rule')} the old config had off will now report findings, which go into the baseline: ${reporting.map(rule => `\`${rule}\``).join(', ')}.`,
                    ''
                  ]
                : []),
              ...(lowered.length > 0
                ? [
                    `${plural(lowered.length, 'rule')} the old config ran at a stricter level now ${lowered.length === 1 ? 'takes' : 'take'} pawl's lower one: ${lowered.map(item => `\`${item.rule}\` (${item.old} to ${item.standard})`).join(', ')}. Set ${lowered.length === 1 ? 'it' : 'them'} under \`rules\`, or migrate without \`--adopt-standard\`, to keep the old level.`,
                    ''
                  ]
                : [])
            ]
          })(),
          '| Rule | Old config | Standard |',
          '| --- | --- | --- |',
          ...plan.effective.adopted.map(
            item =>
              `| \`${item.rule}\` | ${item.old}${item.off && item.old !== 'off' ? ', off for some files' : ''} | ${item.standard} |`
          ),
          ''
        ]
      : []),
    '## Levels kept from the old config',
    '',
    'These are in `rules` in the policy file. Delete a line to take the standard level.',
    '',
    ...(plan.changed.length > 0
      ? [
          '| Rule | Standard | Kept |',
          '| --- | --- | --- |',
          ...plan.changed.map(change => `| \`${change.rule}\` | ${change.standard} | ${change.kept} |`)
        ]
      : ['None.']),
    '',
    ...(plan.policyKept.length > 0
      ? [
          "## Kept at the policy's level",
          '',
          'The old config had these looser. The policy this repo now extends decides their level, so they are not in the policy file. Unless the policy locks a rule, you can still loosen it under `rules`.',
          '',
          '| Rule | Policy | Old config |',
          '| --- | --- | --- |',
          ...plan.policyKept.map(change => `| \`${change.rule}\` | ${change.standard} | ${change.kept} |`),
          ''
        ]
      : []),
    ...(plan.policy.overrides?.length
      ? [
          plan.effective ? '## Overrides' : '## Ordered rule scopes',
          '',
          plan.effective
            ? 'These entries are in `overrides` in the policy, broadest first. Later matching entries win. The patterns also apply to files added after migration.'
            : 'These entries are in `overrides` in the policy, in their original order. Later matching entries win. The patterns also apply to files added after migration.',
          '',
          '| Files | Rule levels | Rules with options |',
          '| --- | --- | --- |',
          ...plan.policy.overrides.map(
            override =>
              `| ${override.files.map(file => `\`${file}\``).join(', ')} | ${Object.keys(override.rules ?? {}).length} | ${Object.keys(override.options ?? {}).length} |`
          ),
          ''
        ]
      : []),
    ...(plan.leftOut.length > 0
      ? [
          '## Left out',
          '',
          'The policy cannot say these parts of the old config, so the migration carried everything else. Each one says what to do.',
          '',
          ...plan.leftOut.map(item => `- ${item}`),
          ''
        ]
      : []),
    '## Options Biome does not take',
    '',
    'The policy carries the options of these rules for ESLint and Oxlint. Where Biome is the linter, it enforces them with its own options.',
    '',
    list(plan.biomeOptions),
    '',
    '## Rules that cannot run yet',
    '',
    ...(plan.notEnforced.length > 0
      ? plan.notEnforced.map(item => `- \`${item.rule}\` needs ${item.needs}`)
      : ['None.']),
    '',
    '## Replaced by the formatter',
    '',
    list(plan.formatting),
    '',
    '## Replaced by import sorting',
    '',
    list(plan.importSorting),
    '',
    '## Added by the standard',
    '',
    list(plan.added),
    ...(plan.notes.length > 0 ? ['', '## Migration notes', '', ...plan.notes.map(note => `- ${note}`)] : []),
    ''
  ]

  return lines.join('\n')
}

/** The lines `pawl migrate` prints before it asks to go ahead. */
export const describeMigration = (plan: MigratePlan): string[] => {
  const stricter = plan.changed.filter(change => rank(change.kept) > rank(change.standard)).length
  const rows: [number, string][] = [
    [plan.total, 'rules on in the old config'],
    [plan.same, 'already at the same level in the pawl standard and its packs'],
    [
      plan.changed.length,
      `kept at the old level (${stricter} stricter than the standard, ${plan.changed.length - stricter} looser)`
    ],
    ...(plan.policyKept.length > 0
      ? [[plan.policyKept.length, "looser in the old config, now at the policy's level"] satisfies [number, string]]
      : []),
    [plan.formatting.length, 'formatting rules, now done by the formatter'],
    [plan.importSorting.length, 'import ordering rules, now done by import sorting'],
    [plan.added.length, 'rules the standard adds (their existing findings go to the baseline)']
  ]
  if (plan.policy.overrides?.length) rows.push([plan.policy.overrides.length, 'ordered rule scopes kept in overrides'])
  if (plan.leftOut.length > 0) rows.push([plan.leftOut.length, 'parts left out (see the migration report)'])
  const width = Math.max(...rows.map(([count]) => String(count).length))
  const style = Object.entries(plan.policy.style ?? {}).map(([key, value]) => `${key}: ${String(value)}`)

  return [
    `Read   ${plan.source} (${plural(plan.samples.length, 'sample file')})`,
    '',
    ...rows.map(([count, text]) => `  ${String(count).padStart(width)}  ${text}`),
    '',
    ...(plan.packs.length > 0 ? [`Packs  ${plan.packs.join(', ')}`] : []),
    ...(style.length > 0 ? [`Style  ${style.join(', ')}`] : []),
    ...plan.actions.map(
      action => `${action.kind === 'create' ? 'Write ' : 'Update'} ${action.path}  (${action.summary})`
    )
  ]
}
