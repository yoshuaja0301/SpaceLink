/**
 * SpaceLink — templates: notes whose text new notes start with.
 *
 * Part of the first download, as every new note may be made from one. Nothing
 * in a template is ever run as code.
 */
import { formatMoment } from './dates'

export interface TemplateValues {
  /** Name of the note the text is for, for `{{title}}`. */
  title: string
  now: Date
  /** For `{{date}}` and `{{time}}`, in the tokens of `formatMoment`. */
  dateFormat: string
  timeFormat: string
  /** Values of other names, such as `content` for `{{content}}`. */
  extra?: Record<string, string>
}

/** `{{name}}` or `{{name:FORMAT}}`, on one line. */
const NAME = /\{\{[ \t]*([a-z]+)[ \t]*(?::([^{}\n]*))?\}\}/gi

/**
 * `text` with its `{{names}}` filled in. A name that is not known stays as it is
 * written. Done in one go, so braces in what is filled in are not read again.
 */
export function fillTemplate(text: string, { title, now, dateFormat, timeFormat, extra = {} }: TemplateValues): string {
  return text.replace(NAME, (written: string, name: string, format: string | undefined) => {
    if (name === 'date') return formatMoment(format?.trim() || dateFormat, now)
    if (name === 'time') return formatMoment(format?.trim() || timeFormat, now)
    if (format !== undefined) return written
    if (name === 'title') return title
    return Object.hasOwn(extra, name) ? extra[name]! : written
  })
}
