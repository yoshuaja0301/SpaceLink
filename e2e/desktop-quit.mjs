/**
 * What was typed last is saved when the desktop app is closed, on its own web view
 * and with real keys. Not one of the suites of `run.mjs`: it needs a built desktop
 * app, and Linux with Xvfb, xdotool, dbus-run-session and python3.
 *
 *   cargo build -p spacelink-desktop
 *   node e2e/desktop-quit.mjs target/debug/spacelink-desktop
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

const app = resolve(process.argv[2] ?? 'target/debug/spacelink-desktop')
const only = process.argv[3]
if (!existsSync(app)) {
  console.error(`There is no ${app}. Build the desktop app first.`)
  process.exit(1)
}

// Tauri takes the web app from beside the program only in a folder of cargo's with that name, and from /usr/lib otherwise.
const beside = dirname(app)
if (!beside.split(/[\\/]/).slice(-3, -1).includes('target') || !['.cargo-lock', 'dist/index.html'].every((name) => existsSync(join(beside, name)))) {
  console.error(`The app would not find its pages. It has to be in target/debug or target/release, as cargo made it, with dist/ beside it: ${beside}`)
  process.exit(1)
}

/** What a window manager sends when the cross of a window is pressed. `windowclose` of xdotool ends it by force. */
const CROSS = `
import ctypes, sys
x = ctypes.CDLL('libX11.so.6')
x.XOpenDisplay.restype = ctypes.c_void_p
x.XInternAtom.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_int]
x.XInternAtom.restype = ctypes.c_ulong
x.XSendEvent.argtypes = [ctypes.c_void_p, ctypes.c_ulong, ctypes.c_int, ctypes.c_long, ctypes.c_void_p]
class Message(ctypes.Structure):
    _fields_ = [('type', ctypes.c_int), ('serial', ctypes.c_ulong), ('sent', ctypes.c_int), ('display', ctypes.c_void_p),
                ('window', ctypes.c_ulong), ('kind', ctypes.c_ulong), ('format', ctypes.c_int), ('data', ctypes.c_long * 5), ('rest', ctypes.c_long * 12)]
display, window = x.XOpenDisplay(None), int(sys.argv[1])
close = (ctypes.c_long * 5)(x.XInternAtom(display, b'WM_DELETE_WINDOW', 0))
x.XSendEvent(display, window, 0, 0, ctypes.byref(Message(33, 0, 1, display, window, x.XInternAtom(display, b'WM_PROTOCOLS', 0), 32, close)))
x.XFlush(ctypes.c_void_p(display))
`

const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
/** Waits for `find` to give something, at most `ms`. */
async function until(find, what, ms = 30_000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) {
    const found = await find()
    if (found) return found
  }
  throw new Error(`waited in vain for ${what}`)
}

/** One start of the app, in a home and on a screen of its own. */
async function start(nth) {
  const home = mkdtempSync(join(tmpdir(), 'spacelink-quit-'))
  const notes = join(home, 'notes')
  const settings = join(home, 'config', 'md.spacelink.desktop')
  for (const folder of [notes, settings]) mkdirSync(folder, { recursive: true })
  for (const name of ['One', 'Two']) writeFileSync(join(notes, `${name}.md`), `# ${name}\n\nStart.\n`)
  const port = Number(process.env.SPACELINK_E2E_PORT ?? 4890) + nth
  writeFileSync(
    join(settings, 'settings.json'),
    JSON.stringify({ version: 1, vault: notes, port, token: 'a-token-that-is-long-enough-0123456789', role: 'host', share: { enabled: false, port: port + 100 }, startAtLogin: false }),
  )
  const display = `:${90 + nth}`
  const env = { ...process.env, DISPLAY: display, HOME: home, XDG_CONFIG_HOME: join(home, 'config'), XDG_DATA_HOME: join(home, 'data'), XDG_CACHE_HOME: join(home, 'cache'), WEBKIT_DISABLE_COMPOSITING_MODE: '1' }
  delete env.DBUS_SESSION_BUS_ADDRESS
  const screen = spawn('Xvfb', [display, '-screen', '0', '1280x900x24', '-nolisten', 'tcp'], { stdio: 'ignore' })
  await until(() => existsSync(`/tmp/.X11-unix/X${90 + nth}`), 'the screen')
  const bus = spawn('dbus-run-session', ['--', app, 'spacelink://open?path=One.md'], { env, stdio: 'ignore' })
  let isOver = false
  bus.on('exit', () => (isOver = true))

  const x = (...args) => spawnSync('xdotool', args, { env, encoding: 'utf8' }).stdout.trim()
  const windows = () => x('search', '--onlyvisible', '--name', '.').split('\n').filter((id) => id && /SpaceLink|One|Two/.test(x('getwindowname', id)) && Number(/WIDTH=(\d+)/.exec(x('getwindowgeometry', '--shell', id))?.[1]) > 100)
  /** The app itself and what it started, by the parent of each process. */
  const processes = () => {
    const all = readdirSync('/proc').filter((id) => /^\d+$/.test(id)).flatMap((id) => {
      try {
        const [, name, parent] = /^\d+ \((.*)\) \S (\d+)/s.exec(readFileSync(`/proc/${id}/stat`, 'utf8'))
        return [{ id: Number(id), name, parent: Number(parent) }]
      } catch {
        return []
      }
    })
    const mine = new Set([bus.pid])
    for (let size = 0; size !== mine.size; ) {
      size = mine.size
      for (const { id, parent } of all) if (mine.has(parent)) mine.add(id)
    }
    return all.filter(({ id }) => mine.has(id))
  }
  const itself = () => processes().find(({ name }) => app.endsWith(`/${name}`) || name === 'spacelink-deskt')?.id

  const one = await until(() => windows()[0], 'the window')
  await sleep(6000)
  const pc = {
    windows,
    processes,
    read: (name) => readFileSync(join(notes, `${name}.md`), 'utf8'),
    focus: async (id) => {
      x('windowraise', id)
      x('windowfocus', '--sync', id)
      await sleep(300)
    },
    key: (...keys) => x('key', '--clearmodifiers', ...keys),
    type: (text) => x('type', '--delay', '15', text),
    /** Clicks behind the text of the note, and to its end. */
    intoText: async (id) => {
      const [, width, height] = /WIDTH=(\d+)[\s\S]*HEIGHT=(\d+)/.exec(x('getwindowgeometry', '--shell', id))
      x('mousemove', '--window', id, String(Math.round(width * 0.6)), String(Math.round(height * 0.6)), 'click', '1')
      await sleep(300)
      x('key', 'ctrl+End')
      await sleep(1500)
    },
    close: (id) => spawnSync('python3', ['-c', CROSS, id], { env }),
    stop: () => process.kill(itself(), 'SIGTERM'),
    shot: (name) => spawnSync('import', ['-window', 'root', name], { env }),
    isOver: () => isOver,
    over: (ms = 15_000) => until(() => isOver, 'the end of the app', ms),
    end: async () => {
      for (const { id } of processes()) if (id !== process.pid) try { process.kill(id, 'SIGKILL') } catch { /* gone */ }
      screen.kill()
      await sleep(300)
      rmSync(home, { recursive: true, force: true, maxRetries: 5 })
      rmSync(`/tmp/.X${90 + nth}-lock`, { force: true })
    },
  }
  await pc.focus(one)
  return { pc, one }
}

/** Opens the note that is shown in a window of its own. */
async function second(pc, one) {
  pc.key('ctrl+shift+p')
  await sleep(700)
  pc.type('Open in new window')
  await sleep(700)
  pc.key('Return')
  const other = await until(() => pc.windows().find((id) => id !== one), 'the second window')
  await sleep(5000)
  return other
}

const SAID = 'Typed just before the end.'
const must = (isTrue, what) => {
  if (!isTrue) throw new Error(what)
}
/** The processes of the pages, the oldest first. */
const pages = (pc) => pc.processes().filter(({ name }) => name.startsWith('WebKitWebProces')).map(({ id }) => id).sort((a, b) => a - b)
const isSaved = (pc) => must(pc.read('One').includes(SAID), `on the disk is ${JSON.stringify(pc.read('One'))}`)

const cases = {
  async 'the window is closed'({ pc, one }) {
    await pc.intoText(one)
    pc.type(SAID)
    pc.close(one)
    await pc.over()
    isSaved(pc)
  },
  async 'Ctrl+Q'({ pc, one }) {
    await pc.intoText(one)
    pc.type(SAID)
    pc.key('ctrl+q')
    await pc.over()
    isSaved(pc)
  },
  async 'the system ends it'({ pc, one }) {
    await pc.intoText(one)
    pc.type(SAID)
    pc.stop()
    await pc.over()
    isSaved(pc)
  },
  async 'typed in one of two windows, and quit'({ pc, one }) {
    const other = await second(pc, one)
    await pc.focus(other)
    await pc.intoText(other)
    pc.type(SAID)
    pc.key('ctrl+q')
    await pc.over()
    isSaved(pc)
  },
  async 'only the second window is closed'({ pc, one }) {
    const other = await second(pc, one)
    await pc.focus(other)
    await pc.intoText(other)
    pc.type(SAID)
    pc.close(other)
    await until(() => !pc.windows().includes(other), 'the end of the window')
    isSaved(pc)
    must(!pc.isOver() && pc.windows().includes(one), 'the app went as well')
  },
  async 'all windows are closed at once, and nothing goes on unseen'({ pc, one }) {
    const other = await second(pc, one)
    await pc.focus(other)
    await pc.intoText(other)
    pc.type(SAID)
    pc.close(other)
    pc.close(one)
    await pc.over()
    isSaved(pc)
  },
  async 'a page that does not answer is asked about, and does not hold the app for ever'({ pc, one }) {
    await pc.intoText(one)
    pc.type(SAID)
    const held = pages(pc)
    must(held.length > 0, 'there is no web process')
    for (const id of held) process.kill(id, 'SIGSTOP')
    const before = pc.windows()
    pc.close(one)
    const question = await until(() => pc.windows().find((id) => !before.includes(id)), 'the question')
    must(!pc.isOver(), 'it went without a question')
    // Kept open, and closed once more when the page is there again.
    await pc.focus(question)
    pc.key('Escape')
    await until(() => !pc.windows().includes(question), 'the end of the question')
    for (const id of held) process.kill(id, 'SIGCONT')
    await sleep(500)
    pc.close(one)
    await pc.over()
    isSaved(pc)
  },
  async 'typed in a window that had nothing to save, while the quit waits for another one'({ pc, one }) {
    const other = await second(pc, one)
    await pc.focus(other)
    await pc.intoText(other)
    // The first window's page is the older one.
    const [page] = pages(pc)
    process.kill(page, 'SIGSTOP')
    pc.key('ctrl+q')
    await sleep(400)
    pc.type(SAID)
    await sleep(100)
    process.kill(page, 'SIGCONT')
    await pc.over()
    isSaved(pc)
  },
  async 'the cross of a second window is pressed twice, and nothing is asked once it is gone'({ pc, one }) {
    const other = await second(pc, one)
    await pc.focus(other)
    await pc.intoText(other)
    pc.type(SAID)
    pc.close(other)
    await sleep(60)
    pc.close(other)
    await until(() => !pc.windows().includes(other), 'the end of the window')
    await sleep(4500)
    must(pc.windows().join() === one, 'it asked about a window that is gone')
    isSaved(pc)
  },
  async 'Enter in the question loses nothing, and "Quit anyway" quits'({ pc, one }) {
    await pc.intoText(one)
    pc.type(SAID)
    for (const id of pages(pc)) process.kill(id, 'SIGSTOP')
    const before = pc.windows()
    const asked = () => pc.windows().find((id) => !before.includes(id))
    pc.close(one)
    const question = await until(asked, 'the question')
    await pc.focus(question)
    pc.key('Return')
    // It tries again, and asks again.
    await until(() => !pc.windows().includes(question), 'the end of the question')
    const again = await until(() => pc.isOver() || asked(), 'the second question')
    must(!pc.isOver(), 'Enter quit without saving')
    await pc.focus(again)
    pc.key('Tab', 'Return')
    await pc.over()
  },
}

let bad = 0
for (const [nth, [name, run]] of Object.entries(cases).entries()) {
  if (only && !name.includes(only)) continue
  let world
  try {
    world = await start(nth)
    await run(world)
    console.log(`ok   ${name}`)
  } catch (error) {
    bad += 1
    console.log(`FAIL ${name}: ${error.message}`)
    if (process.env.SPACELINK_SHOTS) world?.pc.shot(join(process.env.SPACELINK_SHOTS, `quit-${nth}.png`))
  } finally {
    await world?.pc.end()
  }
}
process.exit(bad === 0 ? 0 : 1)
