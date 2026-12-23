// @vitest-environment node
/**
 * Several PCs, one vault, links that misbehave: nothing typed may be lost.
 *
 * See `src/test/manyPcs.ts` for what is simulated and what is checked. By
 * default a few seeds with short plans run. To look for more:
 *
 *   SPACELINK_FUZZ_SEEDS=2000 npx vitest run src/state/manyPcs.test.ts
 *
 * SPACELINK_FUZZ_SEEDS      how many seeds
 * SPACELINK_FUZZ_FROM       the first seed (1)
 * SPACELINK_FUZZ_FILES      "canvas": the plans with canvases in place of notes
 * SPACELINK_FUZZ_AT_ONCE    how many run side by side (40)
 * SPACELINK_FUZZ_TIMES      how often each runs; one seed many times brings
 *                           back a failure that needs close timing (1)
 * SPACELINK_FUZZ_SHRINK=1   cut the first failure down to the steps it needs
 * SPACELINK_FUZZ_PLAN       a JSON file with a plan to run instead of seeds
 * SPACELINK_FUZZ_OUT        a file the failures are added to, in full
 * SPACELINK_SERVER_CMD      run against this server instead of the Node one
 *
 * A failure prints the plan and everything that happened, by the millisecond.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { appendFileSync, readFileSync } from 'node:fs'
import { installNetwork, planFor, report, run, shrink, withCanvases } from '../test/manyPcs'
import type { Outcome, Plan } from '../test/manyPcs'

const setting = (name: string): string => process.env[`SPACELINK_FUZZ_${name}`] ?? ''
const SEEDS = Number(setting('SEEDS') || 0)
const FEW = 25
const SHORT_MS = 4000
const FROM = Number(setting('FROM') || 1)
const AT_ONCE = Number(setting('AT_ONCE') || 40)
const TIMES = Number(setting('TIMES') || 1)

/** Looking for more: only what is asked for runs, and each run gets longer to settle. */
const SEARCHING = SEEDS > 0 || setting('PLAN') !== ''
const SETTLE_MS = SEARCHING ? 25_000 : 9000

/**
 * Whether a run went wrong. A PC that shows an old text because reading the new
 * one failed does not count: the app leaves that for the next event or a reload.
 */
const failed = ({ problems }: Outcome): boolean => problems.some(({ kind }) => kind !== 'stale')

/** The plans to run: those of the seeds asked for, or the first few that are over soon. */
function plansToRun(): Plan[] {
  if (setting('PLAN')) return [JSON.parse(readFileSync(setting('PLAN'), 'utf8')) as Plan]
  const canvases = setting('FILES') === 'canvas' ? withCanvases : (plan: Plan): Plan => plan
  if (SEEDS > 0) return Array.from({ length: SEEDS }, (_, index) => canvases(planFor(FROM + index)))
  const plans: Plan[] = []
  for (let seed = FROM; plans.length < FEW; seed += 1) {
    const plan = planFor(seed)
    if (plan.steps.at(-1)!.at < SHORT_MS) plans.push(plan)
  }
  return plans
}

/** Run them all, and answer with those that went wrong. */
async function runAll(plans: Plan[]): Promise<Outcome[]> {
  const waiting = plans.flatMap((plan) => Array.from({ length: TIMES }, () => plan))
  const failures: Outcome[] = []
  const worker = async (): Promise<void> => {
    for (let plan = waiting.shift(); plan; plan = waiting.shift()) {
      const outcome = await run(plan, { settleMs: SETTLE_MS })
      if (!failed(outcome)) continue
      failures.push(outcome)
      if (setting('OUT')) appendFileSync(setting('OUT'), `${report(outcome)}\n\n`)
    }
  }
  await Promise.all(Array.from({ length: AT_ONCE }, worker))
  return failures
}

/** Plans that failed once, cut down to the steps it took. */
const REDUCED: Record<string, Omit<Plan, 'seed'>> = {
  'an edit waiting behind a refused save is not saved over the other PC’s text': {
    trips: [300, 0],
    autosave: 200,
    patience: 2500,
    notes: ['A.md', 'B.md'],
    steps: [
      { at: 335, pc: 1, do: 'type', note: 'A.md', follow: false, place: 1 },
      { at: 532, pc: 2, do: 'type', note: 'A.md', follow: false, place: 1 },
      { at: 669, pc: 2, do: 'reload' },
      { at: 697, pc: 1, do: 'reload' },
      { at: 909, pc: 1, do: 'type', note: 'A.md', follow: false, place: 0 },
    ],
  },
  'a slow read after another PC’s rename does not take back what was saved since': {
    trips: [5, 5],
    autosave: 200,
    patience: 2500,
    notes: ['A.md'],
    steps: [
      { at: 990, pc: 2, do: 'fault', request: 'read', what: 'held', ms: 900 },
      { at: 1000, pc: 1, do: 'rename', note: 'A.md', follow: false, to: 'C.md' },
      { at: 1200, pc: 2, do: 'type', note: 'C.md', follow: false, place: 1 },
      { at: 2300, pc: 2, do: 'type', note: 'C.md', follow: false, place: 1 },
    ],
  },
  'an unsaved note is kept when another was renamed to its name while out of reach': {
    trips: [5, 5],
    autosave: 200,
    patience: 2500,
    notes: ['A.md'],
    steps: [
      { at: 1000, pc: 2, do: 'offline', ms: 1500 },
      { at: 1050, pc: 2, do: 'create', note: 'C.md' },
      { at: 1200, pc: 2, do: 'type', note: 'C.md', follow: false, place: 1 },
      { at: 1500, pc: 1, do: 'rename', note: 'A.md', follow: false, to: 'C.md' },
    ],
  },
  'a note made elsewhere while the server was out of reach is not deleted unseen': {
    trips: [5, 300],
    autosave: 200,
    patience: 5000,
    notes: ['A.md'],
    steps: [
      { at: 1000, pc: 2, do: 'offline', ms: 900 },
      { at: 1050, pc: 2, do: 'create', note: 'B.md' },
      { at: 1100, pc: 1, do: 'create', note: 'B.md' },
      { at: 1200, pc: 1, do: 'type', note: 'B.md', follow: false, place: 1 },
      { at: 2000, pc: 2, do: 'delete', note: 'B.md', follow: false },
    ],
  },
  'a new note does not replace one renamed to its name while the name was checked': {
    trips: [120, 30],
    autosave: 200,
    patience: 900,
    notes: ['A.md', 'B.md'],
    steps: [
      { at: 900, pc: 2, do: 'create', note: 'C.md' },
      { at: 915, pc: 2, do: 'rename', note: 'A.md', follow: false, to: 'C.md' },
    ],
  },
  'a new note does not replace one another PC made while the name was checked': {
    trips: [5, 30],
    autosave: 200,
    patience: 5000,
    notes: ['A.md'],
    steps: [
      { at: 1000, pc: 2, do: 'fault', request: 'list', what: 'held', ms: 2000 },
      { at: 1050, pc: 2, do: 'create', note: 'B.md' },
      { at: 1200, pc: 1, do: 'create', note: 'B.md' },
      { at: 1300, pc: 1, do: 'type', note: 'B.md', follow: false, place: 1 },
    ],
  },
  'a rename while another PC’s edit is being read does not take the edit back': {
    trips: [300, 300, 5],
    autosave: 400,
    patience: 2500,
    notes: ['A.md'],
    steps: [
      { at: 100, pc: 3, do: 'type', note: 'A.md', follow: false, place: 0 },
      { at: 780, pc: 1, do: 'rename', note: 'A.md', follow: false, to: 'C.md' },
    ],
  },
  'an edit typed under a name the note was refused is not saved over the note that has it': {
    trips: [5, 300],
    autosave: 200,
    patience: 5000,
    notes: ['A.md', 'B.md'],
    steps: [
      { at: 1000, pc: 2, do: 'rename', note: 'A.md', follow: false, to: 'C.md' },
      { at: 1020, pc: 2, do: 'type', note: 'C.md', follow: false, place: 1 },
      { at: 1050, pc: 1, do: 'rename', note: 'B.md', follow: false, to: 'C.md' },
    ],
  },
  'an edit waiting behind a delete is not saved over the version that kept the note': {
    trips: [5, 300],
    autosave: 200,
    patience: 5000,
    notes: ['A.md'],
    steps: [
      { at: 1000, pc: 1, do: 'type', note: 'A.md', follow: false, place: 1 },
      { at: 1000, pc: 2, do: 'type', note: 'A.md', follow: false, place: 1 },
      { at: 1250, pc: 2, do: 'type', note: 'A.md', follow: false, place: 1 },
      { at: 1300, pc: 2, do: 'delete', note: 'A.md', follow: false },
    ],
  },
  'a rename does not carry off the note another PC gave the old name to': {
    trips: [5, 120],
    autosave: 200,
    patience: 2500,
    notes: ['A.md', 'B.md'],
    steps: [
      { at: 1000, pc: 1, do: 'delete', note: 'A.md', follow: false },
      { at: 1030, pc: 1, do: 'rename', note: 'B.md', follow: false, to: 'A.md' },
      { at: 1020, pc: 2, do: 'rename', note: 'A.md', follow: false, to: 'C.md' },
    ],
  },
  'another PC’s rename heard late does not put unsaved text over the note it names': {
    trips: [120, 120],
    autosave: 200,
    patience: 900,
    notes: ['C.md'],
    steps: [
      { at: 2098, pc: 1, note: 'A.md', follow: true, do: 'type', place: 1 },
      { at: 2306, pc: 1, note: 'B.md', follow: false, do: 'rename', to: 'B.md' },
      { at: 2374, pc: 2, note: 'C.md', follow: true, do: 'type', place: 1 },
      { at: 2456, pc: 2, do: 'stall stream', ms: 1439 },
      { at: 2600, pc: 2, do: 'reload' },
      { at: 2733, pc: 2, note: 'B.md', follow: true, do: 'rename', to: 'B.md' },
      { at: 2840, pc: 2, do: 'fault', request: 'save', what: 'hung', ms: 620 },
    ],
  },
  'unsaved text is not saved over an edit first seen in a reload': {
    trips: [300, 0],
    autosave: 200,
    patience: 1500,
    notes: ['A.md', 'B.md'],
    steps: [
      { at: 920, pc: 0, note: 'B.md', follow: true, do: 'delete' },
      { at: 1134, pc: 0, do: 'create', note: 'B.md' },
      { at: 1400, pc: 1, do: 'offline', ms: 336 },
      { at: 1416, pc: 2, note: 'A.md', follow: true, do: 'type', place: 1 },
      { at: 1610, pc: 1, note: 'A.md', follow: false, do: 'rename', to: 'B.md' },
      { at: 1762, pc: 1, do: 'reload' },
      { at: 2122, pc: 1, note: 'B.md', follow: true, do: 'rename', to: 'A.md' },
    ],
  },
  'a reload overtaken by connecting again does not drop unsaved text': {
    trips: [5],
    autosave: 800,
    patience: 2500,
    notes: ['A.md'],
    steps: [
      { at: 990, pc: 1, do: 'fault', request: 'list', what: 'held', ms: 1500 },
      { at: 1000, pc: 1, do: 'reload' },
      { at: 1200, pc: 1, do: 'reconnect' },
      { at: 2300, pc: 1, do: 'type', note: 'A.md', follow: false, place: 1 },
    ],
  },
  'a delete asked for during a reload does not take a version not yet shown': {
    trips: [5, 300],
    autosave: 200,
    patience: 5000,
    notes: ['A.md'],
    steps: [
      { at: 990, pc: 2, do: 'stall stream', ms: 2500 },
      { at: 1000, pc: 1, do: 'type', note: 'A.md', follow: false, place: 1 },
      { at: 1400, pc: 2, do: 'reload' },
      { at: 1800, pc: 2, do: 'delete', note: 'A.md', follow: false },
    ],
  },
  'a conflict copy that did not get through is sent again': {
    trips: [300, 5],
    autosave: 200,
    patience: 1000,
    notes: ['A.md'],
    steps: [
      { at: 300, pc: 2, do: 'fault', request: 'save', what: 'slow', ms: 40 },
      { at: 310, pc: 2, do: 'fault', request: 'save', what: 'hung', ms: 0 },
      { at: 320, pc: 1, do: 'type', note: 'A.md', follow: false, place: 1 },
      { at: 500, pc: 2, do: 'type', note: 'A.md', follow: false, place: 0 },
    ],
  },
  'a new note that did not get through before connecting again is sent again': {
    trips: [5, 5],
    autosave: 200,
    patience: 2500,
    notes: ['A.md', 'B.md'],
    steps: [
      { at: 60, pc: 2, do: 'type', note: 'B.md', follow: false, place: 0 },
      { at: 70, pc: 2, do: 'fault', request: 'save', what: 'held', ms: 2230 },
      { at: 350, pc: 2, do: 'reconnect' },
      { at: 430, pc: 2, do: 'fault', request: 'save', what: 'hung', ms: 0 },
      { at: 830, pc: 2, do: 'create', note: 'C.md' },
    ],
  },
  'an attachment is listed although the answer to its upload was lost': {
    trips: [5, 5],
    autosave: 200,
    patience: 2500,
    notes: [],
    steps: [
      { at: 100, pc: 1, do: 'fault', request: 'save', what: 'unheard', ms: 0 },
      { at: 110, pc: 1, do: 'attach', name: 'scan.pdf' },
    ],
  },
  'a new note whose name was taken meanwhile does not stay unsaved': {
    trips: [5, 30],
    autosave: 200,
    patience: 900,
    notes: ['A.md'],
    steps: [
      { at: 1000, pc: 2, do: 'stall stream', ms: 1500 },
      { at: 1000, pc: 2, do: 'fault', request: 'save', what: 'slow', ms: 400 },
      { at: 1050, pc: 2, do: 'create', note: 'B.md' },
      { at: 1200, pc: 1, do: 'create', note: 'B.md' },
      { at: 1250, pc: 1, do: 'type', note: 'B.md', follow: false, place: 1 },
    ],
  },
  'a note goes from the screen although the answer to its delete was lost': {
    trips: [5, 5],
    autosave: 200,
    patience: 900,
    notes: ['A.md', 'B.md'],
    steps: [
      { at: 100, pc: 1, do: 'fault', request: 'delete', what: 'unheard', ms: 0 },
      { at: 110, pc: 1, do: 'delete', note: 'A.md', follow: false },
    ],
  },
  'a note found gone when it is deleted goes from the screen': {
    trips: [5, 30],
    autosave: 200,
    patience: 1500,
    notes: ['A.md', 'B.md'],
    steps: [
      { at: 130, pc: 1, do: 'delete', note: 'B.md', follow: false },
      { at: 131, pc: 2, do: 'cut stream' },
      { at: 600, pc: 2, do: 'delete', note: 'B.md', follow: false },
    ],
  },
  'an edit heard of during a rename that is then undone is read': {
    trips: [5, 300],
    autosave: 200,
    patience: 2500,
    notes: ['A.md', 'C.md'],
    steps: [
      { at: 1000, pc: 1, do: 'type', note: 'A.md', follow: false, place: 1, link: 'C' },
      { at: 1850, pc: 1, do: 'type', note: 'A.md', follow: false, place: 1 },
      { at: 2000, pc: 1, do: 'delete', note: 'C.md', follow: false },
      { at: 2010, pc: 2, do: 'rename', note: 'C.md', follow: false, to: 'B.md' },
    ],
  },
  'a note renamed elsewhere first is shown under one name': {
    trips: [120, 5],
    autosave: 200,
    patience: 1500,
    notes: ['C.md'],
    steps: [
      { at: 100, pc: 1, do: 'rename', note: 'C.md', follow: false, to: 'B.md' },
      { at: 120, pc: 2, do: 'rename', note: 'C.md', follow: false, to: 'A.md' },
    ],
  },
}

describe('many PCs on links that misbehave', () => {
  let restore = (): void => {}
  let drawn: Promise<Outcome[]>
  const reduced = new Map<string, Promise<Outcome>>()

  // All started together: they spend their time waiting for each other's links.
  beforeAll(() => {
    restore = installNetwork()
    drawn = runAll(plansToRun())
    if (SEARCHING) return
    for (const [what, plan] of Object.entries(REDUCED)) reduced.set(what, run({ seed: 0, ...plan }, { settleMs: SETTLE_MS }))
  })
  afterAll(() => restore())

  it.skipIf(SEARCHING).each(Object.keys(REDUCED))('%s', { timeout: 60_000 }, async (what) => {
    const outcome = await reduced.get(what)!
    if (failed(outcome)) expect.fail(report(outcome))
  })

  it('lose nothing, and end up showing the same', { timeout: 7_200_000 }, async () => {
    const failures = await drawn
    const first = failures[0]
    if (!first) return
    const shown = setting('SHRINK') ? await shrink(first, { settleMs: SETTLE_MS }) : first
    const which = failures.map(({ plan, problems }) => `${plan.seed} (${problems[0]!.kind})`).join(', ')
    expect.fail(`${failures.length} runs failed, of seeds ${which}\n\n${report(shown)}`)
  })
})
