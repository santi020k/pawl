/**
 * Writes api.md, the public surface of @santi020k/pawl: every name src/index.ts exports, with its
 * declaration from the built .d.ts files. A change to the API shows up as a diff of this file in
 * review, and `pnpm run check:generated` fails when the file is out of date. Comments are left out,
 * so only a change of shape changes the file. It fails when a public signature refers to a
 * declaration src/index.ts does not export, because a user of the package could not name it.
 * The names src/internal.ts exports are listed without their declarations: semantic versioning
 * does not cover them, but moving a name between the two entries still shows in review.
 * Run after the build with: pnpm run api
 */
import { existsSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  isIdentifier,
  isSourceFile,
  isTypeOnlyExportDeclaration,
  isVariableDeclaration,
  type Node
} from 'typescript/ast'
import { API, type Checker, ModuleKind, SymbolFlags, type Symbol as TsSymbol } from 'typescript/sync'

const withoutComments = (text: string): string =>
  text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .filter(line => line.trim() !== '' && !line.trim().startsWith('//'))
    .join('\n')

/** A const's symbol points at the binding. The declaration in api.md includes 'export declare const'. */
const statements = (symbol: TsSymbol): Node[] =>
  symbol.declarations.flatMap(handle => {
    const node = handle.resolve()

    if (!node || isSourceFile(node)) return []

    const statement = isVariableDeclaration(node) ? node.parent.parent : node

    return isSourceFile(statement.parent) ? [statement] : []
  })

/** Follow named imports and re-exports to the same symbol, even if the local spelling differs. */
const target = (checker: Checker, symbol: TsSymbol): TsSymbol =>
  symbol.flags & SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol

const located = (dist: string, node: Node): string =>
  relative(dist, node.getSourceFile().fileName)
    .split(sep)
    .join('/')
    .replace(/\.d\.ts$/, '.ts')

const entryExports = (checker: Checker, dist: string, entry: string) => {
  const module = checker.getSymbolOfSourceFile(join(dist, entry))

  if (!module) throw new Error(`No module for ${entry}`)

  return checker.getExportsOfModule(module).map(item => {
    const symbol = target(checker, item)
    const declarations = statements(symbol)
    const first = declarations[0]

    if (!first) throw new Error(`No declaration of ${item.name} in ${entry}`)

    const specifier = item.declarations[0]?.resolve()
    const typeOnly = specifier !== undefined && isTypeOnlyExportDeclaration(specifier)

    return { name: item.name, typeOnly, file: located(dist, first), symbol, declarations }
  })
}

/**
 * Ask TypeScript what each identifier means. A property label, parameter or type parameter
 * has its own symbol, even if a top-level declaration shares its name. A literal has none.
 */
const checkReferences = (checker: Checker, dist: string, exported: TsSymbol[]): void => {
  const seen = new Set(exported)
  const referenced = new Set<string>()
  const follow = (symbol: TsSymbol): void => {
    const identifiers: Node[] = []
    const visit = (node: Node): void => {
      if (isIdentifier(node)) identifiers.push(node)
      node.forEachChild(visit)
    }

    // A single const statement can declare several bindings. Only visit this one's signature.
    for (const handle of symbol.declarations) {
      const declaration = handle.resolve()

      if (declaration) visit(declaration)
    }

    for (const reference of checker.getSymbolAtLocation(identifiers)) {
      if (!reference) continue

      const resolved = target(checker, reference)

      if (seen.has(resolved)) continue

      seen.add(resolved)

      const first = statements(resolved)[0]

      if (!first) continue

      const file = located(dist, first)

      if (file.startsWith('../')) continue

      referenced.add(`${resolved.name} (src/${file})`)
      follow(resolved)
    }
  }

  for (const symbol of exported) follow(symbol)

  if (referenced.size > 0)
    throw new Error(
      `Public signatures refer to declarations that src/index.ts does not export, so users cannot name them. Export each one, or keep it out of the public signatures:\n${[...referenced].sort().join('\n')}`
    )
}

const describeApi = (checker: Checker, dist: string) => {
  const exported = entryExports(checker, dist, 'index.d.ts')
  const publicNames = new Set(exported.map(entry => entry.name))
  const internalExports = entryExports(checker, dist, 'internal.d.ts')
  const both = internalExports.filter(entry => publicNames.has(entry.name)).map(entry => entry.name)

  if (both.length > 0) throw new Error(`Exported from both entries: ${both.join(', ')}`)

  checkReferences(
    checker,
    dist,
    exported.map(entry => entry.symbol)
  )

  const sections = exported
    .sort((a, b) => a.name.localeCompare(b.name))
    .map(entry => {
      const text = entry.declarations.map(node => withoutComments(node.getText())).join('\n')

      return `### \`${entry.name}\`${entry.typeOnly ? ' (type)' : ''}\n\nFrom \`src/${entry.file}\`.\n\n\`\`\`ts\n${text}\n\`\`\``
    })

  const internalByFile = new Map<string, string[]>()

  for (const entry of internalExports) {
    const file = `src/${entry.file}`
    const name = `\`${entry.name}\`${entry.typeOnly ? ' (type)' : ''}`

    internalByFile.set(file, [...(internalByFile.get(file) ?? []), name])
  }

  const internalList = [...internalByFile.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([file, names]) => `- \`${file}\`: ${names.sort((a, b) => a.localeCompare(b)).join(', ')}`)
    .join('\n')

  const document = [
    '# @santi020k/pawl public API',
    '',
    '<!-- Generated by scripts/build-api.ts from the built declarations. Do not edit: run "pnpm run api". -->',
    '',
    `${exported.length} exports from \`@santi020k/pawl\`. A change here is a change to what users of the package can rely on: say in the changeset whether it breaks them.`,
    '',
    '## Exports',
    '',
    sections.join('\n\n'),
    '',
    '## `@santi020k/pawl/internal`',
    '',
    `${internalExports.length} exports that semantic versioning does not cover: any release may change them. Only their names are listed, so moving a name to or from \`@santi020k/pawl\` shows here.`,
    '',
    internalList,
    ''
  ].join('\n')

  return { document, exports: exported.length, internal: internalExports.length }
}

export const readApi = (dist: string) => {
  const entries = ['index.d.ts', 'internal.d.ts'].map(file => join(dist, file))

  for (const file of entries)
    if (!existsSync(file)) throw new Error(`dist/${relative(dist, file)} is missing. Run "pnpm run build" first.`)

  const api = new API()

  try {
    const program = api.createProgram(entries, { module: ModuleKind.NodeNext, noLib: true, types: [] })

    return describeApi(program.getProject().checker, dist)
  } finally {
    api.close()
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..')
  const result = readApi(join(root, 'dist'))

  writeFileSync(join(root, 'api.md'), result.document)
  process.stdout.write(`Wrote api.md: ${result.exports} exports, ${result.internal} internal exports\n`)
}
