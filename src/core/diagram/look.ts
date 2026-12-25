/**
 * SpaceLink — the colours of a diagram: those of the app, as the values Mermaid
 * asks for. A picture knows no variables of the page around it, so it is drawn
 * with what they are now, and once more when they change.
 */
import themeCss from '../../styles/theme.css?inline'

export interface Look {
  isDark: boolean
  colours: Readonly<Record<Colour, string>>
}

const NAMES = {
  paper: '--bg-primary',
  soft: '--bg-secondary',
  box: '--bg-tertiary',
  text: '--text-normal',
  muted: '--text-muted',
  accent: '--accent',
  line: '--border-strong',
  error: '--text-error',
  note: '--callout-warning',
  purple: '--code-keyword',
  green: '--code-string',
  orange: '--code-number',
  blue: '--code-function',
  teal: '--code-type',
  pink: '--code-property',
  red: '--code-tag',
  olive: '--code-meta',
} as const
export type Colour = keyof typeof NAMES

const HEX = /^#[0-9a-f]{6}$/i

/** The variables in the sheet of the app. The dark ones stand there twice, with the same values. */
export function fromSheet(css: string, isDark: boolean): Look {
  const block = (isDark ? /\[data-theme=['"]?dark['"]?\]\s*\{([^}]*)\}/ : /:root\s*\{([^}]*)\}/).exec(css)
  const values = new Map([...(block?.[1] ?? '').matchAll(/(--[\w-]+)\s*:\s*([^;]+)/g)].map(([, name, value]) => [name, value!.trim()]))
  return { isDark, colours: pick((name) => values.get(name) ?? '', isDark ? DARK_INK : LIGHT_INK) }
}

/** For a value that is no plain colour: a look of somebody's own may say `oklch(…)`. */
const LIGHT_INK = { paper: '#ffffff', ink: '#22212a' }
const DARK_INK = { paper: '#1e1e22', ink: '#e6e4ee' }

function pick(valueOf: (name: string) => string, { paper, ink }: typeof LIGHT_INK, other?: Look['colours']): Look['colours'] {
  return Object.fromEntries(
    Object.entries(NAMES).map(([colour, name]) => {
      const value = sixDigits(valueOf(name).trim())
      const instead = other?.[colour as Colour] ?? (/^(?:paper|soft|box|line)$/.test(colour) ? paper : ink)
      return [colour, HEX.test(value) ? value.toLowerCase() : instead]
    }),
  ) as Look['colours']
}

/** `#fff` as `#ffffff`: what builds the app writes colours as short as it can. */
const sixDigits = (value: string): string => (/^#[0-9a-f]{3}$/i.test(value) ? value.replace(/[0-9a-f]/gi, '$&$&') : value)

/** For paper, and for a website, whose visitors have no look of their own. */
export const LIGHT = fromSheet(themeCss, false)
export const DARK = fromSheet(themeCss, true)

const luminance = (hex: string): number =>
  [0.2126, 0.7152, 0.0722].reduce((sum, part, i) => sum + part * (parseInt(hex.slice(1 + 2 * i, 3 + 2 * i), 16) / 255) ** 2.2, 0)

/** What the page wears now, a look of somebody's own included. */
export function lookNow(): Look {
  const style = getComputedStyle(document.documentElement)
  const read = (name: string): string => style.getPropertyValue(name)
  const paper = sixDigits(read(NAMES.paper).trim())
  const isDark = HEX.test(paper) && luminance(paper) < 0.18
  const plain = isDark ? DARK : LIGHT
  return { isDark, colours: pick(read, isDark ? DARK_INK : LIGHT_INK, plain.colours) }
}

export const keyOf = ({ colours }: Look): string => Object.values(colours).join('')
