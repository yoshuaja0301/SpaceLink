/**
 * Runs a built SpaceLink with `mcp`, as an AI app does, on the machine that
 * built it: `node build/mcp-smoke.mjs <program>…`. Checks what only the real
 * thing shows, above all on Windows, where a program without a console still
 * has to talk over pipes: that it starts, remembers into a real folder, and
 * recalls it again; that it takes a task and finishes it; that it judges notes
 * that contradict each other, and numbers the sources of an answer with what
 * replaced them; that it shows notes as a table and puts a card on a canvas;
 * that the history says which app did it, why and for which task; that a folder
 * its rules hide stays hidden while the app is closed, and that a change it may
 * only suggest waits; and that the `memory` command tells the same.
 *
 * It writes SpaceLink's settings file for the test, so it is for CI and stops
 * when there is one already.
 */
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'

const PATIENCE = 60_000

const configFolder = {
  win32: () => process.env.APPDATA,
  darwin: () => join(homedir(), 'Library', 'Application Support'),
}[process.platform]?.() ?? process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config')

const settings = join(configFolder, 'md.spacelink.desktop', 'settings.json')
if (existsSync(settings)) throw new Error(`${settings} exists: this PC uses SpaceLink, so the test stays away from it.`)

/** Sends each request in turn and gives back the answers. */
async function talk(program, requests) {
  const child = spawn(program, ['mcp', '--app', 'smoke-test'], { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true })
  const ended = new Promise((done, failed) => {
    child.once('exit', done)
    child.once('error', failed)
  })
  const timer = setTimeout(() => child.kill('SIGKILL'), PATIENCE)
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  const answers = []
  for (const [method, params] of requests) {
    const isRequest = !method.startsWith('notifications/')
    const id = isRequest ? { id: answers.length + 1 } : {}
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...id, method, params })}\n`)
    if (!isRequest) continue
    const { value, done } = await lines.next()
    if (done) throw new Error(`${program} stopped before it answered ${method} (exit code ${await ended})`)
    answers.push(JSON.parse(value))
  }
  child.stdin.end()
  const code = await ended
  clearTimeout(timer)
  if (code !== 0) throw new Error(`${program} ended with ${code}`)
  return answers
}

/** Two notes that contradict each other, as `[path, text]`. */
const DISAGREE = [
  ['Website.md', '- 2026-10-02 (Claude): The site runs on the old server.\n'],
  ['Servers.md', '- 2026-12-20 (Codex): The website was moved to the new server.\n'],
]

/** Runs `memory …` straight, and as the shells of this system run it. */
function memory(program, words) {
  const options = { encoding: 'utf8', timeout: PATIENCE, windowsHide: true }
  const answers = [execFileSync(program, ['memory', ...words], options)]
  const line = words.map((word) => `"${word}"`).join(' ')
  if (process.platform === 'win32') {
    // As the settings window writes it, for PowerShell; and as Node's `exec` does.
    const powershell = `& "${program}" memory ${line} | Out-String`
    answers.push(execFileSync('powershell', ['-NoProfile', '-Command', powershell], options))
    const cmd = { ...options, windowsVerbatimArguments: true }
    answers.push(execFileSync('cmd.exe', ['/d', '/s', '/c', `""${program}" memory ${line}"`], cmd))
  } else {
    answers.push(execFileSync('sh', ['-c', `'${program}' memory ${line}`], options))
  }
  return answers
}

/** Every change, as the history in the notes folder has it. */
function history(notes) {
  const folder = join(notes, '.spacelink', 'history')
  const logs = readdirSync(folder).filter((name) => name.endsWith('.ndjson'))
  const lines = logs.flatMap((name) => readFileSync(join(folder, name), 'utf8').split('\n')).filter(Boolean)
  return lines.map((line) => JSON.parse(line))
}

for (const given of process.argv.slice(2)) {
  const program = resolve(given)
  const notes = mkdtempSync(join(tmpdir(), 'spacelink-smoke-'))
  mkdirSync(join(settings, '..'), { recursive: true })
  const assistant = { enabled: true, access: 'full', folder: 'Memory' }
  const token = 'a-token-that-is-long-enough-0123456789'
  // Port 9 (discard) has no SpaceLink on it: the app is closed.
  writeFileSync(settings, JSON.stringify({ version: 1, vault: notes, port: 9, token, role: 'host', assistant }))
  const rules = [['', 'propose'], ['Memory', 'write'], ['Private', 'none']].map(([folder, access]) => ({ folder, access }))
  const keys = { version: 1, keys: [{ id: '*', kind: 'app', name: 'Any other AI app', access: rules }] }
  writeFileSync(join(settings, '..', 'keys.json'), JSON.stringify(keys))
  mkdirSync(join(notes, 'Private'))
  writeFileSync(join(notes, 'Private', 'Diary.md'), 'Green tea is a secret.\n')
  try {
    const hello = { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'smoke', version: '1' } }
    const task = { task: 'Sort the photos' }
    const [opened, tools, saved, found, ...done] = await talk(program, [
      ['initialize', hello],
      ['notifications/initialized', undefined],
      ['tools/list', {}],
      ['tools/call', { name: 'remember', arguments: { text: 'Likes green tea.', topic: 'About me' } }],
      ['tools/call', { name: 'recall', arguments: { query: 'tea' } }],
      ['tools/call', { name: 'create_task', arguments: { title: task.task, description: 'By year.' } }],
      ['tools/call', { name: 'claim_task', arguments: {} }],
      ['tools/call', { name: 'update_task', arguments: { ...task, text: 'Sorted.', status: 'done' } }],
    ])
    const answers = await talk(program, [
      ['initialize', hello],
      ['notifications/initialized', undefined],
      ['tools/call', { name: 'write_note', arguments: { path: 'Shop.md', content: 'Paint' } }],
      ['tools/call', { name: 'memory_overview', arguments: {} }],
    ])
    const [suggested, overview] = answers.slice(1).map(({ result }) => result.isError === false && result.content[0].text)
    if (!`${suggested}`.startsWith('Not saved yet: ')) throw new Error(JSON.stringify(answers))
    if (!`${overview}`.includes('not in the notes yet: Shop.md.')) throw new Error(JSON.stringify(answers))
    const kept = readdirSync(join(notes, '.spacelink', 'proposals')).filter((name) => name.endsWith('.json'))
    if (kept.length !== 1 || existsSync(join(notes, 'Shop.md'))) throw new Error(`waiting: ${JSON.stringify(kept)}`)
    const names = tools.result.tools.map((tool) => tool.name)
    if (opened.result.serverInfo.name !== 'spacelink' || !names.includes('recall')) throw new Error(JSON.stringify(tools))
    if (!found.result.content[0].text.includes('Likes green tea.')) throw new Error(JSON.stringify([saved, found]))
    if (!readFileSync(join(notes, 'Memory', 'About me.md'), 'utf8').includes('Likes green tea.')) throw new Error('not on disk')
    if (done.some((answer) => answer.result.isError !== false)) throw new Error(JSON.stringify(done))
    const finished = readFileSync(join(notes, 'Memory', 'Tasks', 'Sort the photos.md'), 'utf8')
    if (!/^status: done$/m.test(finished) || !finished.includes('Sorted.')) throw new Error(finished)
    memory(program, ['remember', 'Built the login.', '--topic', 'Shop', '--as', 'Smoke'])
    const changes = history(notes).map(({ actor, path }) => `${actor.kind} ${actor.id}: ${path}`).filter((change) => !change.includes('/Tasks/'))
    // The command was run more than once, in each shell of this system.
    if (changes[0] !== 'ai smoke-test: Memory/About me.md' || changes[1] !== 'ai smoke: Memory/Shop.md') {
      throw new Error(`the history has ${JSON.stringify(changes)}`)
    }
    for (const answer of memory(program, ['recall', 'login'])) {
      if (!/\(Smoke\): Built the login\./.test(answer)) throw new Error(`recall said ${JSON.stringify(answer)}`)
    }
    for (const answer of [found.result.content[0].text, ...memory(program, ['recall', 'secret tea']), ...memory(program, ['overview'])]) {
      if (/Private|Diary|secret\./.test(answer)) throw new Error(`it told of what is hidden: ${JSON.stringify(answer)}`)
    }
    for (const answer of memory(program, ['tasks', '--show', 'done'])) {
      if (!answer.includes('Sort the photos')) throw new Error(`tasks said ${JSON.stringify(answer)}`)
    }
    // From here on, so that the history above is not longer for it.
    const reason = 'Asked for on "Monday" \u2013 in a hurry'
    const [, ...reasoned] = await talk(program, [
      ['initialize', hello],
      ['notifications/initialized', undefined],
      ['tools/call', { name: 'create_task', arguments: { title: 'Plan the trip' } }],
      ['tools/call', { name: 'claim_task', arguments: { task: 'Plan the trip' } }],
      ['tools/call', { name: 'write_note', arguments: { path: 'Memory/Trip.md', content: 'To Rome', why: reason } }],
    ])
    if (reasoned.some((answer) => answer.result.isError !== false)) throw new Error(JSON.stringify(reasoned))
    for (const answer of memory(program, ['edit', 'Memory/Trip.md', '--old', 'Rome', '--new', 'Rome and Rome', '--replace-all', '--why', 'We go twice'])) {
      if (!answer.includes('Memory/Trip.md')) throw new Error(`edit said ${JSON.stringify(answer)}`)
    }
    const [written, ...edited] = history(notes).filter(({ path }) => path === 'Memory/Trip.md')
    if (written.why !== reason || written.task !== 'Memory/Tasks/Plan the trip.md') throw new Error(JSON.stringify(written))
    // A command knows of no task: each is a run of its own.
    if (!edited.length || edited.some(({ why, task }) => why !== 'We go twice' || task !== undefined)) throw new Error(JSON.stringify(edited))
    const invoice = '---\nstatus: open\namount: 450\n---\n'
    writeFileSync(join(notes, 'Memory', 'Invoice.md'), invoice)
    writeFileSync(join(notes, 'Private', 'Invoice.md'), invoice)
    const plan = 'Memory/Plan.canvas'
    const [, rows, drawn, seen] = await talk(program, [
      ['initialize', hello],
      ['notifications/initialized', undefined],
      ['tools/call', { name: 'table', arguments: { filter: 'status == "open"', columns: 'amount * 2' } }],
      ['tools/call', { name: 'edit_canvas', arguments: { path: plan, changes: [{ do: 'add', id: 'a', text: 'Pay it' }] } }],
      ['tools/call', { name: 'read_note', arguments: { path: plan } }],
    ])
    const table = '1 of 1 row.\n\n| file | amount * 2 |\n| --- | --- |\n| Memory/Invoice.md | 900 |'
    if (rows.result.content[0].text !== table) throw new Error(JSON.stringify(rows))
    if (!/^Saved Memory\/Plan\.canvas .*New cards: a = /.test(drawn.result.content[0].text)) throw new Error(JSON.stringify(drawn))
    if (!/\[[0-9a-f]{4}\] text: Pay it/.test(seen.result.content[0].text)) throw new Error(JSON.stringify(seen))
    const cards = JSON.parse(readFileSync(join(notes, plan), 'utf8')).nodes
    if (cards.length !== 1 || cards[0].text !== 'Pay it') throw new Error(JSON.stringify(cards))
    // The list of changes goes through a pipe, as no two shells take quotes the same way.
    const add = JSON.stringify([{ do: 'add', text: 'Second' }])
    const added = execFileSync(program, ['memory', 'canvas', plan, '-'], { input: add, encoding: 'utf8', timeout: PATIENCE, windowsHide: true })
    if (!added.startsWith('Saved Memory/Plan.canvas')) throw new Error(`canvas said ${JSON.stringify(added)}`)
    for (const answer of memory(program, ['table', '--filter', 'amount > 400', '--columns', 'status'])) {
      if (!answer.includes('| Memory/Invoice.md | open |') || answer.includes('Private')) throw new Error(`table said ${JSON.stringify(answer)}`)
    }
    for (const [name, text] of DISAGREE) writeFileSync(join(notes, 'Memory', name), text)
    const [, given] = await talk(program, [
      ['initialize', hello],
      ['notifications/initialized', undefined],
      ['tools/call', { name: 'review', arguments: {} }],
    ])
    const pairs = [...given.result.content[0].text.matchAll(/^\[(p-[0-9a-f]{16})\]$/gm)].map(([, id]) => id)
    if (pairs.length !== 1) throw new Error(JSON.stringify(given))
    const [, filed] = await talk(program, [
      ['initialize', hello],
      ['notifications/initialized', undefined],
      ['tools/call', { name: 'file_review', arguments: { findings: [{ id: pairs[0], verdict: 'outdated', why: 'It moved.' }] } }],
    ])
    if (filed.result.content[0].text !== 'Filed 1: 1 outdated.') throw new Error(JSON.stringify(filed))
    if (!readFileSync(join(notes, 'Memory', 'Review.md'), 'utf8').includes(` ^${pairs[0]}\n`)) throw new Error('not filed')
    // To answer a question with: each passage with its number, its lines, and what replaced it.
    const question = 'Which server does the website run on?'
    const [, cited] = await talk(program, [
      ['initialize', hello],
      ['notifications/initialized', undefined],
      ['tools/call', { name: 'recall', arguments: { query: question, cite: true } }],
    ])
    for (const answer of [cited.result.content[0].text, ...memory(program, ['recall', question, '--cite'])]) {
      const newer = /^## (\d)\. Memory\/Servers\.md:1 /m.exec(answer)?.[1]
      const older = /^## \d\. Memory\/Website\.md:1 [^\n]*\n[^\n]*old server\.\r?\nReplaced by (\d)\./m.exec(answer)?.[1]
      if (!newer || newer !== older || answer.includes('Private')) throw new Error(`recall with cite said ${JSON.stringify(answer)}`)
    }
    for (const answer of memory(program, ['review'])) {
      if (!answer.startsWith('There is nothing to judge')) throw new Error(`review said ${JSON.stringify(answer)}`)
    }
    const input = JSON.stringify([{ notes: ['Servers'], verdict: 'outdated', why: 'It moved again.' }])
    const piped = execFileSync(program, ['memory', 'file-review', '-', '--as', 'Smoke'], { input, encoding: 'utf8', timeout: PATIENCE, windowsHide: true })
    if (piped.trim() !== 'Filed 1: 1 outdated.') throw new Error(`file-review said ${JSON.stringify(piped)}`)
    console.log(`${program}: ${names.length} tools; remembered and recalled, a task done, a reason kept, a table, a canvas, a contradiction filed, sources with numbers, a hidden folder kept, a change waiting, by commands too.`)
  } finally {
    rmSync(join(settings, '..'), { recursive: true, force: true })
    rmSync(notes, { recursive: true, force: true })
  }
}
