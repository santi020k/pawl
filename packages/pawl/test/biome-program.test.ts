import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BIOME_VERSION } from '../src/engines/biome/config.ts'
import { BIOME_BIN, biomeProgram } from '../src/engines/biome/run.ts'
import { resolveBin } from '../src/engines/engine.ts'
import { PACKAGE_ROOT, project } from './helpers.ts'

const launcher = (): string => {
  const found = resolveBin(PACKAGE_ROOT, BIOME_BIN)

  if (!found) throw new Error('Biome is not installed beside pawl.')

  return found
}

describe('how pawl starts Biome', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('runs the native binary beside the launcher, with what the launcher would add to its environment', () => {
    const program = biomeProgram(launcher())

    expect(program.file).not.toBe(process.execPath)
    expect(program.args).toEqual([])
    expect(program.env).toMatchObject({ BIOME_DISTRIBUTION: 'npm', JS_RUNTIME_VERSION: process.version })

    const version = spawnSync(program.file, [...program.args, '--version'], { encoding: 'utf8' })

    expect(version.stdout).toContain(BIOME_VERSION)
  })

  it('runs the launcher where no binary of its own version is beside it, even with another one within reach', () => {
    // Under pnpm, NODE_PATH reaches the Biome pawl is tested with, which is not this launcher's version.
    const root = project({
      'node_modules/@biomejs/biome/package.json': { name: '@biomejs/biome', version: '0.0.1' },
      'node_modules/@biomejs/biome/bin/biome': '#!/usr/bin/env node\n'
    })
    const lone = join(root, 'node_modules/@biomejs/biome/bin/biome')

    expect(biomeProgram(lone)).toEqual({ file: process.execPath, args: [lone] })
    expect(biomeProgram(join(root, 'missing/bin/biome')).file).toBe(process.execPath)
  })

  it('runs the launcher when BIOME_BINARY names another binary, since the launcher is what reads it', () => {
    vi.stubEnv('BIOME_BINARY', '/opt/biome/biome')

    expect(biomeProgram(launcher())).toEqual({ file: process.execPath, args: [launcher()] })
  })
})
