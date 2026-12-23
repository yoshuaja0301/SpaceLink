/// <reference types="node" />
/**
 * Several PCs sharing one vault, for as long as a plan says, over links that
 * misbehave: the simulator behind `src/state/manyPcs.test.ts`.
 *
 * Each PC is the app's own store and sync adapter, in a copy of the modules of
 * its own, talking to a real sync server. Only the network between them is made
 * up, and the readers. A plan is drawn from a seed: who types, renames, deletes
 * or attaches what, when, and which requests are slow, lost or never answered.
 *
 * Every line typed carries a token found nowhere else. When the links are well
 * again and all is quiet, each token must be in a file of the vault, unless
 * somebody threw it away with the line or the note in front of them; every PC
 * must show exactly what the vault holds; and nothing may be left unsaved.
 *
 * The files are notes, or canvases: text files that are not notes, which a
 * store of their own keeps (`src/state/documents.ts`). A PC has the text of a
 * canvas only while a tab shows it, so there the reader opens it first.
 *
 * The clock is the real one, so a seed plays the same plan each time but not
 * to the millisecond: a failure that needs two answers to cross closely may
 * take a few tries to come back.
 */
import { vi } from 'vitest'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

// @ts-expect-error — plain JavaScript, typed by JSDoc rather than declarations
import { startServer } from '../../server/testing/serverUnderTest.mjs'

type StoreModule = typeof import('../state/store')
type VaultModule = typeof import('../core/vault/remoteVault')
type DocumentsModule = typeof import('../state/documents')

const TOKEN = 'm'.repeat(43)
const realFetch = globalThis.fetch
const later = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/* ------------------------------------------------------------------ *
 * Plans
 * ------------------------------------------------------------------ */

/** Which request a fault is for: the PC's next one of this kind. */
export type RequestKind = 'save' | 'read' | 'delete' | 'rename' | 'list' | 'any'

/**
 * What happens to it. `lost`: it never reaches the server. `unheard`: the
 * server does it, and the answer is lost. `hung`: nothing at all, until
 * somebody gives up. `late`: the PC is told it failed, and the server gets it
 * all the same, `ms` later. `slow`: it takes `ms` longer to get there.
 * `held`: the answer takes `ms` longer to come back.
 */
export type FaultKind = 'lost' | 'unheard' | 'hung' | 'late' | 'slow' | 'held'

/** One thing that happens. `pc` 0 is the PC the folder is on, edited without the app. */
export type Step = { at: number; pc: number } & (
  | { do: 'type'; note: string; follow: boolean; place: number; link?: string }
  | { do: 'cut'; note: string; follow: boolean; place: number }
  | { do: 'undo' }
  | { do: 'save' }
  | { do: 'create'; note: string }
  | { do: 'rename'; note: string; follow: boolean; to: string }
  | { do: 'delete'; note: string; follow: boolean }
  | { do: 'attach'; name: string }
  | { do: 'reload' }
  | { do: 'reconnect' }
  | { do: 'fault'; request: RequestKind; what: FaultKind; ms: number }
  | { do: 'offline'; ms: number }
  | { do: 'cut stream' }
  | { do: 'stall stream'; ms: number }
)

export interface Plan {
  seed: number
  /** Each PC's one way trip to the server and back, in ms; as many as there are PCs. */
  trips: number[]
  autosave: number
  /** How long a PC waits for a change to be answered. */
  patience: number
  /** The files the vault starts with: notes, or canvases (`withCanvases`). */
  notes: string[]
  steps: Step[]
}

type Random = () => number

/** Small, and the same everywhere (mulberry32). */
export function randomFrom(seed: number): Random {
  let state = (seed * 0x9e3779b9) >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Few names, so that the PCs keep getting in each other's way. */
const NAMES = ['A.md', 'B.md', 'C.md', 'F/A.md', 'F/B.md']

/** The same plan for canvases in place of notes. */
export function withCanvases(plan: Plan): Plan {
  const canvas = (name: string): string => name.replace(/\.md$/, '.canvas')
  return {
    ...plan,
    notes: plan.notes.map(canvas),
    steps: plan.steps.map((step) => ({
      ...step,
      ...('note' in step ? { note: canvas(step.note) } : {}),
      ...('to' in step ? { to: canvas(step.to) } : {}),
    })) as Step[],
  }
}

/** The plan `seed` stands for. */
export function planFor(seed: number): Plan {
  const random = randomFrom(seed)
  const whole = (from: number, to: number): number => from + Math.floor(random() * (to - from + 1))
  const pick = <T>(from: readonly T[]): T => from[Math.floor(random() * from.length)]!
  const chance = (p: number): boolean => random() < p

  const pcs = pick([2, 2, 2, 3, 3, 4, 5])
  const names = NAMES.slice(0, whole(2, NAMES.length))
  // Not every plan does everything: a few things done often meet each other in
  // ways that a little of everything never gets round to.
  const usual: [Step['do'], number][] = [
    ['cut', 4], ['undo', 3], ['save', 4], ['create', 6], ['rename', 12], ['delete', 6], ['attach', 3],
    ['reload', 3], ['reconnect', 1.5], ['fault', 22], ['offline', 5], ['cut stream', 4], ['stall stream', 5],
  ]
  const kinds: [Step['do'], number][] = [
    ['type', 40],
    ...usual.filter(() => chance(0.6)).map(([kind, weight]): [Step['do'], number] => [kind, weight * pick([0.5, 1, 1, 2, 3])]),
  ]
  const total = kinds.reduce((sum, [, weight]) => sum + weight, 0)
  const kind = (): Step['do'] => {
    let left = random() * total
    for (const [name, weight] of kinds) if ((left -= weight) < 0) return name
    return 'type'
  }
  const hostEdits = chance(0.35) ? 0.12 : 0
  const pause = pick([60, 150, 300])

  const steps: Step[] = []
  let at = 0
  for (let count = whole(8, 45); count > 0; count -= 1) {
    at += chance(0.35) ? whole(0, 25) : Math.floor(random() * random() * pause * 8)
    const host = chance(hostEdits)
    const base = { at, pc: host ? 0 : whole(1, pcs) }
    const which = { note: pick(names), follow: chance(0.45) }
    const doing = host ? pick(['type', 'type', 'create', 'rename', 'delete', 'attach'] as const) : kind()
    switch (doing) {
      case 'type':
        // A few lines in a row, as people type, the autosave going off between some.
        for (let line = chance(0.4) ? whole(2, 5) : 1, when = at; line > 0; line -= 1, when += whole(20, 700)) {
          const link = chance(0.12) ? { link: pick(names).slice(0, -3) } : {}
          steps.push({ ...base, ...which, at: when, do: 'type', place: pick([1, 1, 1, 0, 0.5]), ...link })
        }
        break
      case 'cut':
        steps.push({ ...base, ...which, do: 'cut', place: random() })
        break
      case 'create':
        steps.push({ ...base, do: 'create', note: which.note })
        break
      case 'rename':
        steps.push({ ...base, ...which, do: 'rename', to: pick(names) })
        break
      case 'delete':
        steps.push({ ...base, ...which, do: 'delete' })
        break
      case 'attach':
        steps.push({ ...base, do: 'attach', name: pick(['image.png', 'scan.pdf']) })
        break
      case 'fault': {
        const request = pick(['save', 'save', 'save', 'read', 'read', 'rename', 'delete', 'list', 'any'] as const)
        const what = pick(['lost', 'unheard', 'unheard', 'hung', 'late', 'slow', 'slow', 'held', 'held', 'held'] as const)
        steps.push({ ...base, do: 'fault', request, what, ms: pick([whole(20, 300), whole(200, 1200), whole(800, 2500)]) })
        break
      }
      case 'offline':
        steps.push({ ...base, do: 'offline', ms: pick([whole(50, 500), whole(500, 3000)]) })
        break
      case 'stall stream':
        steps.push({ ...base, do: 'stall stream', ms: whole(100, 2000) })
        break
      default:
        steps.push({ ...base, do: doing })
    }
  }
  steps.sort((a, b) => a.at - b.at)
  return {
    seed,
    trips: Array.from({ length: pcs }, () => pick([0, 0, 5, 30, 120, 300])),
    autosave: pick([200, 200, 400, 800]),
    patience: pick([900, 1500, 2500]),
    notes: names.filter(() => chance(0.6)),
    steps,
  }
}

/* ------------------------------------------------------------------ *
 * The network
 * ------------------------------------------------------------------ */

/** Every PC knows the server under an address of its own, so a request says whose it is. */
const links = new Map<string, Link>()

function kindOf(method: string, address: string): RequestKind {
  if (method === 'PUT') return 'save'
  if (method === 'DELETE') return 'delete'
  if (address.startsWith('/api/rename')) return 'rename'
  if (address.startsWith('/api/files') || address.startsWith('/api/bundle')) return 'list'
  return address.startsWith('/api/file?') ? 'read' : 'any'
}

/** One PC's connection to the server. */
class Link {
  readonly address: string
  faults: { request: RequestKind; what: FaultKind; ms: number }[] = []
  offline = false
  /** The change stream says nothing until then. */
  stalledUntil = 0
  stream: FeedStream | null = null
  /** Requests on their way, each with what ends it. */
  readonly pending = new Set<(why: string) => void>()
  /** Notes whose last read failed. The app leaves such a note as it was until it hears of it again. */
  readonly unread = new Set<string>()

  constructor(
    readonly name: string,
    readonly server: string,
    readonly trip: number,
    private readonly traffic: { changing: number },
    readonly log: (line: string) => void,
  ) {
    this.address = `http://${name}.test`
    links.set(`${name}.test`, this)
  }

  async fetch(url: URL, init: RequestInit = {}): Promise<Response> {
    if (this.offline) throw new TypeError('offline')
    const method = init.method ?? 'GET'
    const address = decodeURIComponent(url.pathname + url.search)
    const kind = kindOf(method, url.pathname + url.search)
    const at = this.faults.findIndex((fault) => fault.request === kind || (fault.request === 'any' && kind !== 'any'))
    const fault = at === -1 ? null : this.faults.splice(at, 1)[0]!
    const condition = (init.headers as Record<string, string> | undefined)?.['if-match']
    const body = typeof init.body === 'string' ? ` ${JSON.stringify(init.body)}` : ''
    const what = `${method} ${address}${condition ? ` if-match ${condition.slice(0, 6)}` : ''}${body}`

    let over = ''
    let end = (_: string): void => {}
    const ended = new Promise<never>((_, reject) => {
      end = (why) => {
        if (over) return
        over = why
        this.log(`   ${why}: ${what}`)
        if (kind === 'read') this.unread.add(url.searchParams.get('path')!)
        reject(new TypeError(why))
      }
    })
    ended.catch(() => {})
    this.pending.add(end)
    init.signal?.addEventListener('abort', () => end('given up on'))

    const send = async (): Promise<Response> => {
      const changes = method !== 'GET'
      if (changes) this.traffic.changing += 1
      try {
        const response = await realFetch(`${this.server}${url.pathname}${url.search}`, {
          method,
          headers: init.headers,
          body: init.body,
        })
        const answer = await response.arrayBuffer()
        const etag = response.headers.get('etag')
        this.log(`   ${what} -> ${response.status}${etag ? ` ${etag.slice(0, 7)}` : ''}${kind === 'save' || kind === 'read' ? ` ${JSON.stringify(new TextDecoder().decode(answer).slice(0, 300))}` : ''}`)
        return new Response(answer.byteLength ? answer : null, { status: response.status, headers: response.headers })
      } finally {
        if (changes) this.traffic.changing -= 1
      }
    }
    const travel = async (): Promise<Response> => {
      await later(this.trip / 2 + (fault?.what === 'slow' ? fault.ms : 0))
      if (over) return ended
      switch (fault?.what) {
        case 'hung':
          this.log(`   never answered: ${what}`)
          return ended
        case 'late':
          void later(fault.ms).then(send).catch(() => {})
          end('failed, though the server gets it later')
          return ended
        case 'lost':
          end('lost on the way')
          return ended
      }
      const response = await send()
      await later(this.trip / 2 + (fault?.what === 'held' ? fault.ms : 0))
      if (fault?.what === 'unheard') end('answer lost')
      if (over) return ended
      over = 'answered'
      this.log(`   answered: ${method} ${address}`)
      if (kind === 'read') this.unread.delete(url.searchParams.get('path')!)
      return response
    }
    try {
      return await Promise.race([travel(), ended])
    } finally {
      this.pending.delete(end)
    }
  }

  drop(why: string): void {
    for (const end of [...this.pending]) end(why)
    this.stream?.drop()
  }

  /** Nothing goes wrong from here on. */
  mend(): void {
    this.faults = []
    this.offline = false
    this.stalledUntil = 0
    // A request nobody waits for with a limit would hang for good; a
    // connection that dead is found out in the end.
    const old = [...this.pending]
    setTimeout(() => {
      for (const end of old) if (this.pending.has(end)) end('found dead')
    }, 2000)
  }
}

/** An `EventSource` built on `fetch`: Node's needs a flag, and this one can be cut. */
class FeedStream extends EventTarget {
  onopen: (() => void) | null = null
  onmessage: ((event: { data: string }) => void) | null = null
  onerror: (() => void) | null = null
  open = false
  private readonly connection = new AbortController()
  private closed = false
  private readonly link: Link
  private readonly path: string

  constructor(address: string) {
    super()
    const url = new URL(address)
    this.link = links.get(url.host)!
    this.path = url.pathname + url.search
    this.link.stream = this
    void this.follow()
  }

  private async follow(): Promise<void> {
    try {
      await later(this.link.trip / 2)
      if (this.link.offline) throw new Error('offline')
      const response = await realFetch(`${this.link.server}${this.path}`, { signal: this.connection.signal })
      if (!response.ok || !response.body) throw new Error(String(response.status))
      let said = this.arrive(Promise.resolve(), () => {
        this.open = true
        this.link.log('   stream open')
        this.onopen?.()
      })
      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let pending = ''
      for (;;) {
        const { value, done } = await reader.read()
        if (done) throw new Error('ended')
        pending += decoder.decode(value, { stream: true })
        for (let end = pending.indexOf('\n\n'); end !== -1; end = pending.indexOf('\n\n')) {
          const lines = pending.slice(0, end).split('\n')
          pending = pending.slice(end + 2)
          const type = lines.find((line) => line.startsWith('event:'))?.slice(6).trim() ?? 'message'
          const data = lines.find((line) => line.startsWith('data:'))?.slice(5).trim()
          if (data === undefined) continue
          said = this.arrive(said, () => {
            if (type !== 'message') return void this.dispatchEvent(new Event(type))
            this.link.log(`   hears ${data}`)
            this.onmessage?.({ data })
          })
        }
      }
    } catch {
      this.open = false
      if (!this.closed) this.onerror?.()
    }
  }

  /** In order, each after the trip here and whatever the stream is stalled for. */
  private arrive(after: Promise<void>, happen: () => void): Promise<void> {
    const due = later(this.link.trip / 2)
    return after.then(async () => {
      await due
      while (!this.gone() && this.link.stalledUntil > Date.now()) await later(this.link.stalledUntil - Date.now())
      if (!this.gone()) happen()
    })
  }

  private gone(): boolean {
    return this.closed || this.connection.signal.aborted
  }

  /** The connection drops, without anybody having closed it. */
  drop(): void {
    this.connection.abort()
  }

  close(): void {
    this.closed = true
    this.open = false
    this.connection.abort()
  }
}

/** Put the made-up network in place; returns what takes it out again. */
export function installNetwork(): () => void {
  const before = (globalThis as { EventSource?: unknown }).EventSource
  ;(globalThis as { EventSource?: unknown }).EventSource = FeedStream
  globalThis.fetch = (input, init) => {
    const url = new URL(String(input))
    const link = links.get(url.host)
    return link ? link.fetch(url, init) : realFetch(input, init)
  }
  return () => {
    globalThis.fetch = realFetch
    ;(globalThis as { EventSource?: unknown }).EventSource = before
  }
}

/* ------------------------------------------------------------------ *
 * The PCs, and the run
 * ------------------------------------------------------------------ */

/** Loaded one at a time: the module registry is reset for each, so each gets its own store. */
let loading: Promise<unknown> = Promise.resolve()
function loadApp(): Promise<{ store: StoreModule; vault: VaultModule; documents: DocumentsModule }> {
  const loaded = loading.then(async () => {
    vi.resetModules()
    return {
      store: await import('../state/store'),
      vault: await import('../core/vault/remoteVault'),
      documents: await import('../state/documents'),
    }
  })
  loading = loaded.catch(() => {})
  return loaded
}

export interface Outcome {
  plan: Plan
  /** What is wrong, worst first; empty when nothing is. */
  problems: { kind: 'lost' | 'attachment' | 'differs' | 'unsaved' | 'stuck' | 'threw' | 'stale'; what: string }[]
  log: string[]
}

let runs = 0
const plain = (text: string): string => text.replace(/\r\n?/g, '\n')
const isNote = (path: string): boolean => path.endsWith('.md')
const isCanvas = (path: string): boolean => path.endsWith('.canvas')
const isText = (path: string): boolean => isNote(path) || isCanvas(path)

/** Every file of the vault, by path; not what the server keeps for itself in it. */
async function filesIn(vault: string): Promise<Map<string, string>> {
  const files = new Map<string, string>()
  for (const entry of await readdir(vault, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile()) continue
    const full = join(entry.parentPath, entry.name)
    if (full.startsWith(join(vault, '.spacelink'))) continue
    files.set(full.slice(vault.length + 1), await readFile(full, 'utf8').catch(() => ''))
  }
  return files
}

/** One reader at one PC. */
class Pc {
  readonly typed: string[] = []
  /** Notes being deleted: still on the screen, and nobody types in one they are throwing away. */
  readonly leaving = new Set<string>()
  constructor(
    readonly number: number,
    readonly link: Link,
    readonly store: StoreModule['useAppStore'],
    readonly documents: DocumentsModule,
    readonly connect: () => ReturnType<VaultModule['createRemoteVault']>,
  ) {
    // Once the change is over, as the screen is drawn.
    store.subscribe(() => queueMicrotask(() => this.follow()))
  }

  /** What the tabs on the screen hold open, as their views do: one on a file that is gone from its tab lets go of it. */
  private readonly views = new Map<string, () => void>()
  private follow(): void {
    const shown = new Set(
      this.store.getState().panes.flatMap(({ tabs, activeTabId }) =>
        tabs.flatMap((tab) => (tab.id === activeTabId && tab.path !== null && isCanvas(tab.path) ? [tab.path] : [])),
      ),
    )
    for (const [path, leave] of [...this.views]) {
      if (shown.has(path)) continue
      this.views.delete(path)
      leave()
    }
    for (const path of shown) if (!this.views.has(path)) this.views.set(path, this.documents.openDocument(path))
  }

  /** Whether a tab on the screen is about the canvas. */
  shows(path: string): boolean {
    return this.views.has(path)
  }

  has(path: string): boolean {
    const state = this.store.getState()
    return state.notes.has(path) || (isCanvas(path) && state.attachments.some((file) => file.path === path))
  }

  /** Put the file on the screen. Resolves to whether there is a text in it to work on. */
  async open(path: string): Promise<boolean> {
    this.store.getState().openFile(path)
    if (isNote(path)) return true
    for (let wait = 0; wait < 40 && this.documents.documentAt(path)?.status === 'loading'; wait += 1) await later(25)
    return this.workable(path)
  }

  /** Whether the text is on the screen, and not of a file the reader began to delete or rename meanwhile. */
  workable(path: string): boolean {
    return this.shown() === path && !this.leaving.has(path)
  }

  setText(path: string, text: string): void {
    if (isNote(path)) this.store.getState().setNoteContent(path, text)
    else this.documents.setDocumentText(path, text)
  }

  /** The files with unsaved text, and those being saved. */
  unsaved(): { dirty: string[]; saving: string[] } {
    const { dirty, saving } = this.store.getState()
    const documents = this.documents.unsavedDocuments().map(({ path }) => path)
    return {
      dirty: [...dirty, ...documents],
      saving: [...saving, ...documents.filter((path) => this.documents.documentAt(path)?.saving)],
    }
  }

  /** The files whose text this PC has, and that text. */
  texts(paths: Iterable<string>): Map<string, string> {
    const texts = new Map([...this.store.getState().notes].map(([path, note]) => [path, note.content]))
    for (const path of paths) {
      const document = isCanvas(path) ? this.documents.documentAt(path) : undefined
      if (document?.status === 'ready') texts.set(path, document.text)
    }
    for (const { path } of this.documents.unsavedDocuments()) texts.set(path, this.documents.documentAt(path)!.text)
    return texts
  }

  /** The note in front of the reader. */
  shown(): string | null {
    const state = this.store.getState()
    const path = state.activeTab()?.path ?? null
    if (path === null) return null
    return state.notes.has(path) || (isCanvas(path) && this.documents.documentAt(path)?.status === 'ready') ? path : null
  }

  /** The note a step is about: the one named, or the one on the screen. */
  choose(note: string, follow: boolean): string | null {
    const named = this.has(note) ? note : null
    const path = follow ? (this.shown() ?? named) : (named ?? this.shown())
    return path !== null && !this.leaving.has(path) ? path : null
  }

  textOf(path: string): string {
    if (isCanvas(path)) return this.documents.documentAt(path)?.text ?? ''
    return this.store.getState().notes.get(path)?.content ?? ''
  }
}

const TOKENS = /p\d+n\d+\./g

export interface RunOptions {
  /** How long the vault may take to settle once the links are well. */
  settleMs?: number
  /** Press save everywhere once the links are well, for a build that does not send again by itself. */
  saveAtEnd?: boolean
}

export async function run(plan: Plan, { settleMs = 25_000, saveAtEnd = false }: RunOptions = {}): Promise<Outcome> {
  const id = (runs += 1)
  const vault = await mkdtemp(join(tmpdir(), 'spacelink-many-pcs-'))
  const log: string[] = []
  const began = Date.now()
  let zero = began
  const say = (who: string, line: string): void => void log.push(`${String(Date.now() - zero).padStart(6)} ${who} ${line}`)
  const problems: Outcome['problems'] = []

  /** Every token typed, and why each that may be gone may be: who threw it away. */
  const typed = new Map<string, string>()
  const thrown = new Map<string, Map<string, string>>()
  const throwAway = (text: string, act: string, why: string): void => {
    for (const token of text.match(TOKENS) ?? []) {
      if (!thrown.has(token)) thrown.set(token, new Map())
      thrown.get(token)!.set(act, why)
    }
  }
  let count = 0
  const newToken = (pc: number): string => {
    const token = `p${pc}n${(count += 1)}.`
    typed.set(token, pc === 0 ? 'the host' : `PC${pc}`)
    return token
  }
  const attached: { path: string; bytes: string }[] = []

  const onDisk = (path: string): string => join(vault, path)
  const put = (path: string, text: string): void => {
    mkdirSync(dirname(onDisk(path)), { recursive: true })
    writeFileSync(onDisk(path), text)
  }
  for (const note of plan.notes) put(note, `${newToken(0)}\n`)

  const server: { base: string; stop: () => Promise<void> } = await startServer({
    vault,
    token: TOKEN,
    distDir: join(vault, '__no_dist__'),
  })
  const traffic = { changing: 0 }
  const pcs: Pc[] = []
  const acts: Promise<unknown>[] = []

  /** What the reader does; its promise is kept, and a throw is a finding. */
  const act = (who: string, what: string, doing: () => Promise<unknown>): void => {
    let finished = false
    const done = doing().then(
      () => void (finished = true),
      (error: unknown) => {
        finished = true
        problems.push({ kind: 'threw', what: `${who} ${what}: ${error instanceof Error ? error.stack : String(error)}` })
      },
    )
    acts.push(Promise.race([done, later(settleMs + 60_000)]))
    unfinished.push(() => (finished ? null : `${who} ${what}`))
  }
  const unfinished: (() => string | null)[] = []

  const byHost = async (step: Step, act: string): Promise<void> => {
    // Another program and the server cannot keep out of each other's way: a
    // file written between the server's look at it and its own write is
    // replaced. That moment is known, and not what is being looked for.
    while (traffic.changing > 0) await later(1)
    switch (step.do) {
      case 'type': {
        const path = existsSync(onDisk(step.note)) ? step.note : null
        if (!path) return
        const text = readFileSync(onDisk(path), 'utf8')
        const line = `${newToken(0)}\n`
        say('host', `types ${line.trim()} in ${path}`)
        const next = step.place < 0.5 ? line + text : text.replace(/([^\n])$/, '$1\n') + line
        if (step.follow) {
          put(`${path}.swap`, next)
          renameSync(onDisk(`${path}.swap`), onDisk(path))
        } else put(path, next)
        return
      }
      case 'create': {
        if (existsSync(onDisk(step.note))) return
        const line = `${newToken(0)}\n`
        say('host', `makes ${step.note} with ${line.trim()}`)
        put(step.note, line)
        return
      }
      case 'rename':
        if (!existsSync(onDisk(step.note)) || existsSync(onDisk(step.to))) return
        say('host', `renames ${step.note} to ${step.to}`)
        mkdirSync(dirname(onDisk(step.to)), { recursive: true })
        renameSync(onDisk(step.note), onDisk(step.to))
        return
      case 'delete':
        if (!existsSync(onDisk(step.note))) return
        say('host', `deletes ${step.note}`)
        throwAway(readFileSync(onDisk(step.note), 'utf8'), act, `the host deleted ${step.note}`)
        rmSync(onDisk(step.note))
        return
      case 'attach': {
        const path = `attachments/${step.name}`
        if (existsSync(onDisk(path))) return
        const bytes = `bytes ${newToken(0)}`
        typed.delete(bytes.slice(6))
        say('host', `copies in ${path}`)
        put(path, bytes)
        attached.push({ path, bytes })
        return
      }
    }
  }

  const byReader = async (pc: Pc, step: Step, act: string): Promise<void> => {
    const who = `PC${pc.number} `
    const state = pc.store.getState
    switch (step.do) {
      case 'type': {
        const path = pc.choose(step.note, step.follow)
        if (path === null || !(await pc.open(path)) || !pc.workable(path)) return
        const token = newToken(pc.number)
        const line = step.link ? `${token} [[${step.link}]]` : token
        const lines = pc.textOf(path).replace(/\n$/, '').split('\n')
        lines.splice(Math.round(step.place * lines.length), 0, line)
        say(who, `types ${line} in ${path}`)
        pc.typed.push(token)
        pc.setText(path, `${lines.join('\n')}\n`)
        return
      }
      case 'cut': {
        const path = pc.choose(step.note, step.follow)
        if (path === null || !(await pc.open(path)) || !pc.workable(path)) return
        const lines = pc.textOf(path).split('\n')
        const at = Math.floor(step.place * lines.length)
        if (!lines[at]) return
        say(who, `cuts ${lines[at]} from ${path}`)
        throwAway(lines[at], act, `${who}cut the line`)
        lines.splice(at, 1)
        pc.setText(path, lines.join('\n'))
        return
      }
      case 'undo': {
        const path = pc.shown()
        const token = pc.typed.pop()
        if (path === null || token === undefined || pc.leaving.has(path)) return
        const lines = pc.textOf(path).split('\n')
        const at = lines.findIndex((line) => line.includes(token))
        if (at === -1) return
        say(who, `takes back ${token} in ${path}`)
        throwAway(lines[at]!, act, `${who}undid it`)
        lines.splice(at, 1)
        pc.setText(path, lines.join('\n'))
        return
      }
      case 'save':
        say(who, 'saves everything')
        return state().saveAll()
      case 'create': {
        say(who, `makes ${step.note}`)
        const path = await (isNote(step.note)
          ? state().createNote(step.note, `# ${step.note}\n\n`)
          : state().createTextFile(step.note, `# ${step.note}\n\n`))
        // Unlike a note, a file is there once the vault has it, or it was said that it could not be made.
        if (path === null && isCanvas(step.note)) return
        // Only another vault being opened stops it, and these PCs keep to one.
        if (path === null) throw new Error(`${who}could not make ${step.note}`)
        say(who, `made ${path}`)
        state().openFile(path)
        return
      }
      case 'rename': {
        const path = pc.choose(step.note, step.follow)
        if (path === null || path === step.to) return
        say(who, `renames ${path} to ${step.to}`)
        await (isNote(path) ? state().renameNote(path, step.to) : state().renameFile(path, step.to))
        say(who, `renamed ${path}`)
        return
      }
      case 'delete': {
        const path = pc.choose(step.note, step.follow)
        // The reader deletes what is in front of them.
        if (path === null || !(await pc.open(path)) || !pc.workable(path)) return
        say(who, `deletes ${path}`)
        throwAway(pc.textOf(path), act, `${who}deleted ${path}`)
        pc.leaving.add(path)
        // A delete the vault turned down has thrown nothing away. A message left
        // on the screen by an earlier one says nothing about this one.
        let refused = false
        const earlier = new Set(state().toasts)
        const stop = pc.store.subscribe(({ toasts }) => {
          refused ||= toasts.some(
            (toast) =>
              !earlier.has(toast) &&
              (toast.message.endsWith('so it was not deleted.') || toast.message.startsWith(`Could not delete ${path}: File not found`)),
          )
        })
        await (isNote(path) ? state().deleteNote(path) : state().deleteFile(path))
        stop()
        pc.leaving.delete(path)
        say(who, `${pc.has(path) ? 'still has' : 'deleted'} ${path}`)
        if (refused && pc.has(path)) for (const why of thrown.values()) why.delete(act)
        return
      }
      case 'attach': {
        const bytes = `bytes ${newToken(pc.number)}`
        typed.delete(bytes.slice(6))
        const done = await state().attachFile(new File([bytes], step.name))
        say(who, `attached ${bytes} as ${done?.path ?? 'nothing'}`)
        if (done) attached.push({ path: done.path, bytes })
        return
      }
      case 'reload':
        say(who, 'reloads the vault')
        return state().reloadVault()
      case 'reconnect': {
        // The same vault, another way in. What is unsaved in a note the vault
        // no longer has is offered as a download, and this reader says no.
        const adapter = await pc.connect().catch(() => null)
        if (!adapter) return
        say(who, 'connects again')
        const unsaved = new Map<string, string>()
        const stop = pc.store.subscribe((now, then) => {
          if (now.adapter !== then.adapter) {
            for (const path of then.dirty) unsaved.set(path, then.notes.get(path)?.content ?? '')
          }
          if (now.dialog && now.dialog !== then.dialog) {
            const { dialog } = now
            for (const [path, text] of unsaved) {
              if (dialog.message?.includes(path)) throwAway(text, act, `${who}turned down the download`)
            }
            queueMicrotask(() => state().resolveDialog(false))
          }
        })
        await state().openVault(adapter)
        await later(0)
        stop()
        return
      }
      case 'fault':
        pc.link.faults.push({ request: step.request, what: step.what, ms: step.ms })
        return
      case 'offline':
        say(who, `goes offline for ${step.ms} ms`)
        pc.link.offline = true
        pc.link.drop('cut off')
        await later(step.ms)
        pc.link.offline = false
        say(who, 'is back')
        return
      case 'cut stream':
        say(who, 'loses the change stream')
        pc.link.stream?.drop()
        return
      case 'stall stream':
        pc.link.stalledUntil = Date.now() + step.ms
        return
    }
  }

  /** What is not as it should be right now. */
  const look = async (): Promise<Outcome['problems']> => {
    const wrong: Outcome['problems'] = []
    const files = await filesIn(vault)
    const notes = new Map([...files].filter(([path]) => isText(path)).map(([path, text]) => [path, plain(text)]))
    const everything = [...notes.values()].join('\n')
    for (const [token, by] of typed) {
      if (everything.includes(token) || thrown.get(token)?.size) continue
      const where = pcs.flatMap((pc) =>
        [...pc.texts(notes.keys())].filter(([, text]) => text.includes(token)).map(([path]) => `PC${pc.number} still shows it in ${path}`),
      )
      wrong.push({ kind: 'lost', what: `${token} typed by ${by} is in no file${where.length ? ` (${where.join('; ')})` : ''}` })
    }
    for (const { path, bytes } of attached) {
      if (files.get(path) !== bytes) wrong.push({ kind: 'attachment', what: `${path} should hold "${bytes}", and holds ${JSON.stringify(files.get(path))}` })
    }
    for (const pc of pcs) {
      const state = pc.store.getState()
      const texts = pc.texts(notes.keys())
      for (const path of new Set([...notes.keys(), ...texts.keys()])) {
        const [there, here] = [notes.get(path), texts.get(path)]
        // One that no tab shows is only a name in the listing, below.
        if (here === undefined && isCanvas(path) && !pc.shows(path)) continue
        if (there !== here) wrong.push({ kind: pc.link.unread.has(path) ? 'stale' : 'differs', what: `PC${pc.number} shows ${path} as ${JSON.stringify(here)}, the vault holds ${JSON.stringify(there)}` })
      }
      const listed = state.attachments.map(({ path }) => path).sort().join(', ')
      const there = [...files.keys()].filter((path) => !isNote(path)).sort().join(', ')
      if (listed !== there) wrong.push({ kind: 'differs', what: `PC${pc.number} lists the attachments ${listed}; the vault holds ${there}` })
      const { dirty, saving } = pc.unsaved()
      if (dirty.length || saving.length) {
        wrong.push({ kind: 'unsaved', what: `PC${pc.number} has unsaved ${dirty.join(', ')}, saving ${saving.join(', ')}` })
      }
    }
    for (const left of unfinished) {
      const what = left()
      if (what) wrong.push({ kind: 'stuck', what: `never finished: ${what}` })
    }
    return wrong
  }

  try {
    for (const [index, trip] of plan.trips.entries()) {
      const number = index + 1
      const link = new Link(`pc${number}-${id}`, server.base, trip, traffic, (line) => say(`PC${number} `, line))
      const app = await loadApp()
      const connect = () => app.vault.createRemoteVault({ url: link.address, token: TOKEN, answerMs: plan.patience })
      pcs.push(new Pc(number, link, app.store.useAppStore, app.documents, connect))
    }
    await Promise.all(
      pcs.map(async (pc) => {
        pc.store.getState().updateSettings({ autosaveDelay: plan.autosave })
        await pc.store.getState().openVault(await pc.connect())
        pc.store.subscribe(({ toasts }, before) => {
          for (const toast of toasts) if (!before.toasts.includes(toast)) say(`PC${pc.number} `, `   says "${toast.message}"`)
        })
      }),
    )
    for (let wait = 0; wait < 200 && !pcs.every((pc) => pc.link.stream?.open); wait += 1) await later(10)

    zero = Date.now()
    for (const [index, step] of plan.steps.entries()) {
      const wait = zero + step.at - Date.now()
      if (wait > 0) await later(wait)
      const pc = pcs[step.pc - 1]
      if (step.pc > 0 && !pc) continue
      act(step.pc === 0 ? 'the host' : `PC${step.pc}`, JSON.stringify(step), () =>
        pc ? byReader(pc, step, `step ${index}`) : byHost(step, `step ${index}`),
      )
    }

    // The faults still to come get their chance, then every link is well.
    await later(plan.autosave + 100)
    say('all ', 'the links are well again')
    for (const pc of pcs) pc.link.mend()
    if (saveAtEnd) for (const pc of pcs) for (const ms of [500, 3000, 6000]) setTimeout(() => void pc.store.getState().saveAll(), ms)

    // Quiet means looking right a few times running: an echo may still be on
    // its way, and it must not undo anything.
    const deadline = Date.now() + settleMs
    let wrong: Outcome['problems'] = []
    for (let quiet = 0; quiet < 5 && Date.now() < deadline; ) {
      await later(100)
      const busy = traffic.changing > 0 || pcs.some((pc) => pc.link.pending.size > 0 || !pc.link.stream?.open || pc.link.offline)
      wrong = await look()
      // Not worth waiting for: no file and no screen has it, and nothing is on its way.
      const settled = wrong.every(({ kind }) => kind === 'lost' || kind === 'attachment' || kind === 'stale')
      quiet = !busy && settled ? quiet + 1 : 0
    }
    const worst = ['lost', 'attachment', 'differs', 'unsaved', 'stuck', 'threw', 'stale']
    problems.push(...wrong)
    problems.sort((a, b) => worst.indexOf(a.kind) - worst.indexOf(b.kind))
    if (problems.length > 0) {
      for (const [path, text] of await filesIn(vault)) log.push(`       vault: ${path} ${JSON.stringify(text)}`)
      for (const [token, whys] of thrown) for (const why of whys.values()) log.push(`       ${token} may be gone: ${why}`)
    }
  } finally {
    for (const pc of pcs) {
      pc.link.offline = true
      pc.link.drop('over')
      // Closing the change stream is the only way to stop an adapter, and
      // opening another vault is the only way to close it.
      pc.store.setState({ dirty: new Set() })
      await pc.store.getState().openVault(NOWHERE, { remember: false })
      links.delete(new URL(pc.link.address).host)
    }
    await server.stop()
    await rm(vault, { recursive: true, force: true })
  }
  return { plan, problems, log }
}

/** An empty vault that takes nothing. */
const NOWHERE = {
  kind: 'memory',
  name: 'nowhere',
  writable: false,
  list: async () => [],
} as unknown as Parameters<ReturnType<StoreModule['useAppStore']['getState']>['openVault']>[0]

/* ------------------------------------------------------------------ *
 * Reading a failure
 * ------------------------------------------------------------------ */

/**
 * The shortest plan found that still fails the same way: steps are left out,
 * in ever smaller runs, for as long as one of `tries` runs still shows it.
 */
export async function shrink(failure: Outcome, options: RunOptions = {}, tries = 6): Promise<Outcome> {
  const kind = failure.problems[0]!.kind
  const again = async (plan: Plan): Promise<Outcome | null> => {
    const outcomes = await Promise.all(Array.from({ length: tries }, () => run(plan, options)))
    return outcomes.find((outcome) => outcome.problems.some((problem) => problem.kind === kind)) ?? null
  }
  let best = failure
  for (let size = Math.ceil(best.plan.steps.length / 2); size >= 1; ) {
    let shorter = false
    for (let from = 0; from < best.plan.steps.length; ) {
      const steps = best.plan.steps.filter((_, index) => index < from || index >= from + size)
      const found = await again({ ...best.plan, steps })
      if (found) {
        best = found
        shorter = true
      } else from += size
    }
    if (size === 1 && !shorter) break
    if (!shorter || size > 1) size = Math.max(1, Math.floor(size / 2))
  }
  return best
}

export function report({ plan, problems, log }: Outcome): string {
  return [
    `seed ${plan.seed}: ${problems.map(({ kind, what }) => `${kind}: ${what}`).join('\n  ')}`,
    `plan ${JSON.stringify(plan)}`,
    ...log,
  ].join('\n')
}
