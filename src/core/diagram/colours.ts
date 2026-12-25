/**
 * SpaceLink — the few colours of the app, as all those Mermaid asks for. Apart
 * from `look.ts`, as this goes into the worker and the sheet need not.
 */
import type { Colour, Look } from './look'

const SERIES = ['purple', 'teal', 'orange', 'blue', 'pink', 'green', 'red', 'olive'] as const satisfies readonly Colour[]

/** Bars come first and lines after them, often over the bars. */
const PLOTS = ['accent', 'orange', 'teal', 'pink', 'green', 'red', 'blue', 'olive'] as const satisfies readonly Colour[]

/** `share` of `over` on `under`. */
export function mix(over: string, under: string, share: number): string {
  const part = (hex: string, i: number): number => parseInt(hex.slice(1 + 2 * i, 3 + 2 * i), 16)
  const hex = [0, 1, 2].map((i) => Math.round(part(over, i) * share + part(under, i) * (1 - share)).toString(16).padStart(2, '0'))
  return `#${hex.join('')}`
}

/** What Mermaid is told. Its other colours it makes of these. */
export function themeVariables({ isDark, colours: c }: Look, fontFamily: string): Record<string, unknown> {
  const box = mix(c.accent, c.paper, isDark ? 0.24 : 0.12)
  const border = mix(c.accent, c.paper, 0.7)
  const strong = SERIES.map((name) => mix(c[name], c.paper, isDark ? 0.42 : 0.6))
  const pale = SERIES.map((name) => mix(c[name], c.paper, isDark ? 0.28 : 0.2))
  const round = (list: readonly string[], length: number): string[] => Array.from({ length }, (_, i) => list[i % list.length]!)
  return {
    darkMode: isDark,
    fontFamily,
    fontSize: '14px',
    background: c.paper,
    primaryColor: box,
    primaryBorderColor: border,
    primaryTextColor: c.text,
    secondaryColor: pale[1],
    secondaryBorderColor: strong[1],
    secondaryTextColor: c.text,
    tertiaryColor: c.soft,
    tertiaryBorderColor: c.line,
    tertiaryTextColor: c.text,
    lineColor: c.muted,
    textColor: c.text,
    titleColor: c.text,
    edgeLabelBackground: c.paper,
    clusterBkg: c.soft,
    clusterBorder: c.line,
    noteBkgColor: mix(c.note, c.paper, isDark ? 0.24 : 0.14),
    noteBorderColor: mix(c.note, c.paper, 0.6),
    noteTextColor: c.text,
    errorBkgColor: c.box,
    errorTextColor: c.error,
    scaleLabelColor: c.text,
    seriesTextColor: c.text,
    seriesColorArray: [...round(pale, 12), ...round(pale, 8)],
    // Nothing is written on a line or a bar.
    plotColorArray: round(PLOTS.map((name) => c[name]), 10),
    pieStrokeColor: c.paper,
    pieOuterStrokeColor: c.paper,
    ...Object.fromEntries(round(pale, 12).flatMap((colour, i) => [[`cScale${i}`, colour], [`cScaleInv${i}`, strong[i % strong.length]], [`cScaleLabel${i}`, c.text]])),
    ...Object.fromEntries(round(strong, 8).flatMap((colour, i) => [[`git${i}`, colour], [`gitInv${i}`, c.paper], [`gitBranchLabel${i}`, c.text]])),
  }
}

/** The dots of the people in a user journey, which are no part of a theme. */
export const peopleColours = ({ colours }: Look): string[] => PLOTS.map((name) => colours[name])
