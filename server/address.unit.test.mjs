// @vitest-environment node
/** Where an address leads, and what a typed one is kept as. */
import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

import { lookedUp, onThisComputer, typedAddress, whereTo, writtenIp } from './address.mjs'

const cases = JSON.parse(readFileSync(new URL('./testing/fixtures/addresses.json', import.meta.url), 'utf8'))
const own = (/** @type {{ ip: string, where: string }[]} */ found) => found.filter(({ where }) => where === 'own').map(({ ip }) => ip)

it('keeps a typed address in one way, or says what is wrong with it', () => {
  for (const { about, typed, ...is } of cases.typed) expect(typedAddress(typed), about).toEqual(is)
  for (const typed of [undefined, null, 7, ['http://127.0.0.1']]) expect(typedAddress(typed)).toEqual({ kept: null, say: 'form' })
})

it('is the same one however it is written, and another one with another port or name', () => {
  for (const { about, before, now, forgets } of cases.key) expect(typedAddress(now).kept !== typedAddress(before).kept, about).toBe(forgets)
})

it('tells home from the world, and both from where nobody is sent', () => {
  for (const { about, ip, where } of cases.places) expect(whereTo(ip), `${about}: ${ip}`).toBe(where)
})

it('looks a name up and leaves nothing out of what it leads to', async () => {
  for (const { about, name, answers, tried } of cases.names) {
    const found = await lookedUp(name, async (asked) => (expect(asked).toBe(name), answers))
    expect(own(found), about).toEqual(tried)
    // Whoever asks can say why there is nowhere to go.
    expect(found.length, about).toBe(new Set(answers.map(writtenIp)).size)
  }
})

it('judges a name anew each time it is looked up', async () => {
  for (const { about, name, looked, tried } of cases.changes) {
    const answers = [...looked]
    for (const each of tried) expect(own(await lookedUp(name, async () => answers.shift())), about).toEqual(each)
  }
})

it('takes a name nobody knows for one that leads nowhere', async () => {
  const nobody = async () => Promise.reject(Object.assign(new Error('getaddrinfo ENOTFOUND gone.local'), { code: 'ENOTFOUND' }))
  expect(await lookedUp('gone.local', nobody)).toEqual([])
})

it('looks an address up nowhere', async () => {
  const never = async () => Promise.reject(new Error('asked'))
  expect(await lookedUp('192.168.1.20', never)).toEqual([{ ip: '192.168.1.20', where: 'own' }])
  expect(await lookedUp('::ffff:7f00:1', never)).toEqual([{ ip: '127.0.0.1', where: 'own' }])
  expect(own(await lookedUp('localhost')).every(onThisComputer)).toBe(true)
})

describe('an address of the new kind', () => {
  it.each([
    ['0:0:0:0:0:0:0:0', '::'],
    ['1:0:0:2:0:0:0:3', '1:0:0:2::3'],
    ['1:0:0:2:3:0:0:4', '1::2:3:0:0:4'], // two rows as long: the first
    ['1:0:2:3:4:5:6:7', '1:0:2:3:4:5:6:7'], // one nought by itself stays
    ['FD12:0:0:0:0:0:0:00A0', 'fd12::a0'],
    ['1::', '1::'],
    ['64:ff9b::192.0.2.33', '64:ff9b::c000:221'],
    ['::ffff:10.0.0.1', '10.0.0.1'],
  ])('%s is written %s', (ip, written) => expect(writtenIp(ip)).toBe(written))

  it('stays as it is when it is none', () => expect(['nas.local', 'fe80::1%eth0', ''].map(writtenIp)).toEqual(['nas.local', 'fe80::1%eth0', '']))
})

it('knows this computer', () => {
  expect(['127.0.0.1', '127.0.1.1', '::1', '0:0:0:0:0:0:0:1', '::ffff:127.0.0.1'].map(onThisComputer)).toEqual(Array(5).fill(true))
  expect(['192.168.1.20', '128.0.0.1', '::2', '127.example.com', ''].map(onThisComputer)).toEqual(Array(5).fill(false))
})
