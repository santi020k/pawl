import assert from 'node:assert/strict'
import { test } from 'node:test'
import { changedNames, previousStandard, raisedLevels } from './standard-compatibility.ts'

test('a release compares with the latest earlier stable release in its compatible line', () => {
  const tags = ['v2.0.0', 'v1.10.0', 'v1.3.0-beta.1', 'v1.2.3', 'v1.2.2', 'v0.7.0']
  assert.equal(previousStandard('1.3.0', tags), 'v1.2.3')
  assert.equal(previousStandard('1.2.3', tags), 'v1.2.2')
  assert.equal(previousStandard('1.3.0-beta.2', tags), 'v1.2.3')
  assert.equal(previousStandard('2.0.0', tags), undefined)
  assert.equal(previousStandard('1.0.0', ['v1.0.0', 'v0.10.0-beta.1', 'v0.9.1', 'v0.9.0']), 'v0.9.1')
  assert.equal(previousStandard('1.0.0', ['v1.0.0-beta.1']), undefined)
  assert.equal(previousStandard('0.8.0', tags), undefined)
  assert.equal(previousStandard('0.7.1', tags), 'v0.7.0')
})

test('new rules start off in both modes and existing rules may keep or lower their level', () => {
  const changes = raisedLevels(
    [
      { name: 'ordinary', level: 'warn' },
      { name: 'strict', level: 'off', strict: 'error' }
    ],
    [
      { name: 'ordinary', level: 'error', strict: 'warn' },
      { name: 'strict', level: 'off', strict: 'warn' },
      { name: 'new-strict', level: 'off', strict: 'error' },
      { name: 'new-on', level: 'warn' },
      { name: 'new-off', level: 'off' }
    ]
  )
  assert.deepEqual(changes, [
    'ordinary: warn to error',
    'new-strict (strict): off to error',
    'new-on: off to warn',
    'new-on (strict): off to warn'
  ])
})

test('renaming a rule with a retained alias preserves its level check', () => {
  const previous = [{ name: 'old', level: 'warn' }] as const
  assert.deepEqual(raisedLevels(previous, [{ name: 'new', aliases: ['old'], level: 'warn' }]), [])
  assert.deepEqual(raisedLevels(previous, [{ name: 'new', aliases: ['old'], level: 'error', strict: 'warn' }]), [
    'old: warn to error'
  ])
})

test('compatible catalogs retain every previously accepted policy name across renames', () => {
  const before = [{ name: 'first', aliases: ['earlier', 'alias'], level: 'off' }] as const
  const renamed = { name: 'next', aliases: ['first', 'earlier', 'alias', 'extra'], level: 'off' } as const
  assert.deepEqual(changedNames(before, [renamed]), [])
  assert.deepEqual(
    changedNames(before, [
      { ...renamed, aliases: ['first'] },
      { name: 'alias', level: 'off' }
    ]),
    ['earlier: removed', 'alias: moved from first to alias']
  )
  assert.ok(changedNames(before, []).includes('first: removed'))
})
