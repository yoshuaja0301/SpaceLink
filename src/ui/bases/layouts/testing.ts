/** SpaceLink — a row of a base for the tests of the layouts, without a vault. */
import type { BaseGroup, BaseRow } from '../../../core/bases/types'

export function propertiesOf(name: string, properties: Record<string, unknown>): BaseRow {
  const path = /\.\w+$/.test(name) ? name : `${name}.md`
  const file = path.slice(path.lastIndexOf('/') + 1)
  return {
    path,
    values: {},
    facts: {
      path,
      name: file,
      basename: file.replace(/\.\w+$/, ''),
      folder: path.slice(0, Math.max(0, path.lastIndexOf('/'))),
      ext: path.slice(path.lastIndexOf('.') + 1),
      size: 0,
      mtime: 0,
      ctime: null,
      tags: [],
      links: [],
      embeds: [],
      properties,
    },
  }
}

export const groupOf = (key: string | null, rows: BaseRow[] = []): BaseGroup => ({ key, label: key ?? 'None', value: key, rows, summaries: {} })
