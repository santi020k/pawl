import { rmSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { readApi } from '../scripts/build-api.ts'
import { project } from './helpers.ts'

const api = (declarations: string, files: Record<string, string> = {}): string => {
  const dist = project({
    'index.d.ts': "export type { Public } from './public.ts';",
    'internal.d.ts': 'export {};',
    'public.d.ts': declarations,
    ...files
  })

  try {
    return readApi(dist).document
  } finally {
    rmSync(dist, { recursive: true, force: true })
  }
}

describe('the public API report', () => {
  it('ignores labels, literals and local bindings that share the name of another declaration', () => {
    const report = api(`
      export declare function helper(): void;
      export interface Secret {}
      export interface Public {
        helper: string;
        mode: 'helper' | "Secret";
        run<Secret>(helper: Secret): Secret;
      }
    `)

    expect(report).toContain('helper: string;')
    expect(report).not.toContain('function helper')
    expect(report).not.toContain('interface Secret')
  })

  it('rejects a genuine reference to a function even when a property has its name', () => {
    expect(() =>
      api(`
        export declare function helper(): void;
        export interface Public { helper: typeof helper; }
      `)
    ).toThrow('helper (src/public.ts)')
  })

  it('accepts a reference to a declaration exported under another name and keeps its overloads', () => {
    const report = api(
      `export declare function helper(value: number): number;
      export declare function helper(value: string): string;
      export interface Public { invoke: typeof helper; }`,
      { 'index.d.ts': "export { type Public, helper as invoke } from './public.ts';" }
    )

    expect(report).toContain('### `Public` (type)')
    expect(report).toContain('### `invoke`')
    expect(report).toContain('function helper(value: number): number;')
    expect(report).toContain('function helper(value: string): string;')
  })

  it('follows aliased types and reports unexported declarations through a cycle', () => {
    expect(() =>
      api(
        `import type { Hidden as Local } from './types.ts';
        export interface Public { detail: Local; }`,
        {
          'types.d.ts': 'export interface Hidden { inner: Inner; } interface Inner { outer: Hidden; }'
        }
      )
    ).toThrow('Hidden (src/types.ts)\nInner (src/types.ts)')
  })
})
