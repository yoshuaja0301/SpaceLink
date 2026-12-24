/** The app's own reading of the rules has to give the answers of both servers: one list of cases for all three. */
import { describe, expect, it } from 'vitest'

import type { Access, VaultAdapter } from '../../types'
import cases from '../../../server/testing/fixtures/access-cases.json'
import { accessBy, isDenied, mayMakeIn, mayWriteAnything, whyNot, whyNotMake } from './access'

const ruled = (rules: Record<string, string>): VaultAdapter =>
  ({ accessOf: accessBy(Object.entries(rules).map(([folder, access]) => ({ folder, access })), 'person') }) as VaultAdapter

describe('accessBy', () => {
  it('answers every case of the servers as they do', () => {
    const wrong = (cases as { about: string; rules: unknown; kind: string; path: string; expect: Access }[])
      .map((one) => ({ ...one, got: accessBy(one.rules, one.kind === 'person' ? 'person' : 'ai')(one.path) }))
      .filter((one) => one.got !== one.expect)
    expect(cases.length).toBeGreaterThan(100)
    expect(wrong).toEqual([])
  })

  it('says whether anything can be changed at all', () => {
    expect(mayWriteAnything(undefined, 'person')).toBe(true)
    expect(mayWriteAnything([{ folder: '', access: 'read' }], 'person')).toBe(false)
    expect(mayWriteAnything([{ folder: '', access: 'read' }, { folder: 'Work', access: 'write' }], 'person')).toBe(true)
    expect(mayWriteAnything([{ folder: 'Work', access: 'read' }], 'ai')).toBe(false)
  })
})

describe('what the screen asks', () => {
  it('has no rules for a vault that has none', () => {
    expect(isDenied(null, 'a.md')).toBe(false)
    expect(whyNotMake({} as VaultAdapter, 'a.md')).toBeNull()
  })

  it('lets nobody type where only suggestions are allowed: every save would be one', () => {
    const rules = [{ folder: '', access: 'propose' }, { folder: 'Memory', access: 'write' }]
    const vault = { accessOf: accessBy(rules, 'ai') } as VaultAdapter
    expect(vault.accessOf!('Plan.md')).toBe('propose')
    expect(isDenied(vault, 'Plan.md')).toBe(true)
    expect(isDenied(vault, 'Memory/Tea.md')).toBe(false)
  })

  it('names the folder in which nothing can be made, or the one name', () => {
    const vault = ruled({ '': 'read', Work: 'write', 'Work/Pay': 'read' })
    expect(whyNot(vault, 'Home.md')).toBe('You can read this note but not change it.')
    expect(whyNot(vault, 'plan.canvas')).toBe('You can read this file but not change it.')
    expect(whyNot(vault, 'Work/x.md')).toBeNull()
    expect(mayMakeIn(vault, 'Work')).toBe(true)
    expect(whyNotMake(vault, 'x.md')).toBe('You are not allowed to make notes in the top folder.')
    expect(whyNotMake(vault, 'Work/Pay/x.png', 'files')).toBe('You are not allowed to make files in "Work/Pay".')
    // The rule for the folder is one for the note with its name.
    expect(whyNotMake(vault, 'Work/Pay.md')).toBe('You are not allowed to make "Pay.md".')
  })
})
