/**
 * SpaceLink — HTML that leaves too much open.
 *
 * For each tag the browser looks through everything that is still open, and it
 * opens formatting such as `<font>` again wherever it was not ended. A note with
 * 3,000 tags without an end held the window for 20 seconds, and so did a small
 * one that another note shows 100 times. So beyond more than anybody nests, a
 * tag that opens one thing more is left out; its text stays. HTML that stays
 * below that is given back as it is. This is no cleaning: what comes out is
 * still as dangerous as it was.
 */

/** Elements in each other. Chromium does not go deeper than 512 either. */
const MOST_OPEN = 600
/** Formatting that is open at once, by its tags. */
const MOST_FORMATTING = 100

const set = (names: string): ReadonlySet<string> => new Set(names.split(' '))

const VOID = set('area base br col embed hr img input link meta param source track wbr')
/** What the browser opens again behind an end that was not theirs. */
const FORMATTING = set('a b big code em font i nobr s small strike strong tt u')
/** Their end may be left out, so the next one ends them: they never pile up by themselves. */
const ENDS_ITSELF = set('p li dt dd td th tr thead tbody tfoot caption colgroup option optgroup rt rp')
const LISTS = set('ul ol dl menu')
const CELLS = set('td th caption')
/** What stands in these is no HTML. */
const RAW = set('script style textarea title xmp iframe noembed noframes')

const TAG = /<(\/?)([a-z][^\s/>]*)/iy

/** Behind the `>` of the tag whose name ends at `at`, and not one in quotes; -1 when it has none. */
function endOfTag(html: string, at: number): number {
  const next = /[>=]/g
  next.lastIndex = at
  for (let sign = next.exec(html); sign; sign = next.exec(html)) {
    if (sign[0] === '>') return next.lastIndex
    const quote = /\s*(["'])/y
    quote.lastIndex = next.lastIndex
    const found = quote.exec(html)
    if (!found) continue
    const end = html.indexOf(found[1]!, quote.lastIndex)
    if (end === -1) return -1
    next.lastIndex = end + 1
  }
  return -1
}

interface Open {
  name: string
  isLeftOut: boolean
}

/** Whether so many more tags begin than end that something could pile up. Most notes need no more than this. */
function mayPileUp(html: string): boolean {
  let open = 0
  for (const [, end, name] of html.matchAll(/<(\/?)([a-z][^\s/>]*)/gi)) {
    if (end !== '') open = Math.max(0, open - 1)
    else if (!VOID.has(name!.toLowerCase()) && (open += 1) > MOST_FORMATTING) return true
  }
  return false
}

/** `html` without the tags that open more than anybody nests. */
export function withoutPiles(html: string): string {
  if (!mayPileUp(html)) return html
  const open: Open[] = []
  /** Formatting that has no end yet; null where a cell of a table begins, which keeps its own to itself. */
  const formatting: ({ name: string; tag: string } | null)[] = []
  /** How many of each formatting were left out, so that as many ends are. */
  const without = new Map<string, number>()
  let out = ''
  let kept = 0
  let foreign = 0

  /** Where the last `name` is open, not looking beyond one of `walls`; -1 when it is not. */
  const lastOpen = (name: string, walls: ReadonlySet<string>): number => {
    for (let at = open.length - 1, left = 2 * MOST_OPEN; at >= 0 && left > 0; at -= 1, left -= 1) {
      if (open[at]!.name === name) return at
      if (walls.has(open[at]!.name)) return -1
    }
    return -1
  }
  const closeFrom = (at: number): void => {
    for (const { name } of open.splice(at)) {
      if (name === 'svg' || name === 'math') foreign -= 1
      if (CELLS.has(name)) while (formatting.length > 0 && formatting.pop() !== null);
    }
  }
  const leaveOut = (from: number, to: number): void => {
    // Behind a letter something stays in its place, so that what is before and behind it does not become one tag.
    out += html.slice(kept, from) + (/[>\s]/.test(html[from - 1] ?? ' ') ? '' : '<!---->')
    kept = to
  }

  for (let at = html.indexOf('<'); at !== -1; at = html.indexOf('<', at)) {
    if (html.startsWith('<!--', at)) {
      const end = html.indexOf('-->', at + 4)
      if (end === -1) break
      at = end + 3
      continue
    }
    TAG.lastIndex = at
    const found = TAG.exec(html)
    if (!found) {
      at += 1
      continue
    }
    const from = at
    const [begin, end, written] = found as unknown as [string, string, string]
    const name = written.toLowerCase()
    at = endOfTag(html, from + begin.length)
    // The browser reads nothing behind a tag that never ends.
    if (at === -1) break
    const tag = html.slice(from, at)

    if (end !== '') {
      const left = without.get(name) ?? 0
      if (left > 0) {
        without.set(name, left - 1)
        leaveOut(from, at)
        continue
      }
      const place = lastOpen(name, name === 'table' || CELLS.has(name) || name === 'tr' ? set('') : CELLS)
      const isLeftOut = place !== -1 && open[place]!.isLeftOut
      if (FORMATTING.has(name)) {
        const last = formatting.findLastIndex((one) => one === null || one.name === name)
        if (last !== -1 && formatting[last] !== null) formatting.splice(last, 1)
        // Its end does not end what else was opened in it.
        if (place !== -1) open.splice(place, 1)
      } else if (place !== -1) closeFrom(place)
      if (isLeftOut) leaveOut(from, at)
      continue
    }

    if (VOID.has(name) || (foreign > 0 && tag.endsWith('/>'))) continue
    if (RAW.has(name) && foreign === 0) {
      const close = html.slice(at).search(new RegExp(`</${name}`, 'i'))
      if (close === -1) break
      at += close
      continue
    }
    if (ENDS_ITSELF.has(name)) {
      const before = lastOpen(name, name === 'li' || name === 'dt' || name === 'dd' ? LISTS : set('table td th'))
      if (before !== -1) closeFrom(before)
    }
    const isLeftOut = open.length >= MOST_OPEN && !ENDS_ITSELF.has(name)
    if (FORMATTING.has(name)) {
      const alike = formatting.filter((one) => one?.tag === tag)
      // The browser itself forgets the first of four that are the same.
      if (alike.length >= 3) formatting.splice(formatting.indexOf(alike[0]!), 1)
      if (isLeftOut || formatting.length >= MOST_FORMATTING) {
        without.set(name, (without.get(name) ?? 0) + 1)
        leaveOut(from, at)
        continue
      }
      formatting.push({ name, tag })
    }
    if (CELLS.has(name)) formatting.push(null)
    if (name === 'svg' || name === 'math') foreign += 1
    open.push({ name, isLeftOut })
    if (isLeftOut) leaveOut(from, at)
  }
  return kept === 0 ? html : out + html.slice(kept)
}
