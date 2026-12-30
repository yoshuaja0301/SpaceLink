// @vitest-environment node
/**
 * The script that asks a real model, with a made-up one.
 */
import { spawn } from 'node:child_process'
import { join } from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { messageOf, MODEL_KEYS, settingsFor, writeModels } from '../askUnderTest.mjs'
import { NODE_SERVER, TOKEN, vaultWith } from '../historyUnderTest.mjs'
import { answer, says, startModel } from '../modelUnderTest.mjs'
import { questions } from './set.mjs'

// Each starts a server, and a script or two.
vi.setConfig({ testTimeout: 60_000 })

/** @param {...string} args */
function run(...args) {
  const child = spawn(process.execPath, [join(import.meta.dirname, 'try.mjs'), ...args], { stdio: ['ignore', 'pipe', 'pipe'] })
  let said = ''
  for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', (text) => (said += text))
  return new Promise((done, fail) => child.on('error', fail).on('close', (code) => done({ code, said })))
}

const open = []
afterEach(async () => {
  for (const one of open.splice(0)) await one.close()
})

/** A server with the notes of the set, and a model that is told what to answer. */
async function start({ isWritten = true, more = {} } = {}) {
  const vault = await vaultWith(isWritten ? {} : { 'Own.md': 'Something of my own.\n' })
  open.push(vault)
  const model = await startModel()
  open.push(model)
  Object.assign(model.keys, MODEL_KEYS)
  if (isWritten) expect(await run('--write', vault.root)).toMatchObject({ code: 0 })
  await writeModels(vault, settingsFor(model, 'claude', more))
  const server = await vault.open({ command: NODE_SERVER, env: { SPACELINK_MODELS_AT: model.url } })
  return { vault, model, server }
}

/** A model that knows the set: it cites the passage with the words, and has nothing to say when there is none. */
function knowing(request) {
  const message = messageOf(request)
  const question = /\nQuestion: (.*)$/.exec(message)[1]
  const passages = [...message.matchAll(/^\[(\d+)\] .*\n([^]*?)(?=\n\n\[\d+\] |\n<\/notes-)/gm)]
  const { holds = [] } = questions().find((one) => one.question === question) ?? {}
  const cited = holds.flatMap((words) => {
    const passage = passages.find(([, , text]) => text.includes(words))
    return passage ? [says('It is so.', [Number(passage[1]), words])] : []
  })
  return answer(...cited)
}

describe('trying a connected model', () => {
  it('asks nothing before it is told to, and then says how good the answers are', async () => {
    const { model, server } = await start()
    model.always('answer', knowing)
    const before = await run(server.base, TOKEN, '--first', '3')
    expect(before).toMatchObject({ code: 0, said: expect.stringContaining('Nothing was sent.') })
    expect(before.said).toMatch(/^6 questions for .+, about \d+ tokens to read, and what it writes\.$/m)
    expect(model.requests.filter(({ what }) => what === 'answer')).toEqual([])

    // One of them makes something up beside what is right.
    model.next('answer', (request) => {
      const right = JSON.parse(knowing(request))
      return answer(...right.sentences, says('The rest is made up.', [1, 'nobody wrote these words']))
    })
    const { code, said } = await run(server.base, TOKEN, '--first', '3', '--yes')
    expect(said).toMatch(/cited the right passage +3 of 3 /)
    expect(said).toMatch(/said no where there is no answer +3 of 3 /)
    expect(said).toContain('sentences: 3 said, 1 left out (1 quote, 0 cut, 0 none)')
    expect(said).toMatch(/tokens: [1-9]\d* read, [1-9]\d* written/)
    expect(said).not.toContain('not answered')
    expect(code).toBe(0)
    expect(model.requests.filter(({ what }) => what === 'answer')).toHaveLength(6)
  })

  it('gives up when one question after the other fails, and says how many are missing', async () => {
    const { model, server } = await start()
    model.always('answer', { status: 401 })
    const { code, said } = await run(server.base, TOKEN, '--yes')
    expect(code).toBe(1)
    expect(said).toContain('80 not answered')
    expect(model.requests.filter(({ what }) => what === 'answer')).toHaveLength(3)
  })

  it('tells what was answered until the limit of the day was reached', async () => {
    const { model, server } = await start({ more: { limit: 1_000 } })
    model.always('answer', knowing)
    const { code, said } = await run(server.base, TOKEN, '--yes')
    expect(code).toBe(1)
    expect(said).toContain('The limit for today is reached.')
    const count = model.requests.filter(({ what }) => what === 'answer').length
    expect(count).toBeGreaterThan(0)
    expect(said).toMatch(new RegExp(`cited the right passage +${count} of ${count} `))
    expect(said).toContain(`${80 - count} not answered`)
  })

  it('says so when some of the notes are not those of the set', async () => {
    const { vault, model, server } = await start()
    // The first question finds this one, among others.
    await vault.write('Projects/Nusa/Decisions.md', 'Something else.\n')
    const { code, said } = await run(server.base, TOKEN, '--yes')
    expect(code).toBe(1)
    expect(said).toContain('The notes of this server are not those of the set.')
    expect(model.requests.filter(({ what }) => what === 'answer').length).toBeLessThan(2)
  })

  it('sends nothing of a vault that is not the made-up one, and writes over nothing', async () => {
    const { vault, model, server } = await start({ isWritten: false })
    expect(await run('--write', vault.root)).toMatchObject({ code: 1, said: expect.stringContaining('Name a new folder') })
    expect(await run(server.base, TOKEN, '--yes')).toMatchObject({ code: 1, said: expect.stringContaining('80 not answered') })
    expect(model.requests.filter(({ what }) => what === 'answer')).toEqual([])
  })
})
