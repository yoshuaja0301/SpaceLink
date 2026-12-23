/** SpaceLink — choosing one property of a base. */
import type { JSX } from 'react'

import type { PropertyId } from '../../core/bases/types'
import { nameOf } from './labels'
import type { KnownProperty } from './labels'

export interface PropertySelectProps {
  label: string
  known: readonly KnownProperty[]
  value: PropertyId | ''
  /** What no property is called; without it one has to be chosen. */
  none?: string
  /** "File" itself, which a filter can ask about. */
  withFile?: boolean
  onChange(property: PropertyId): void
}

export function PropertySelect({ label, known, value, none, withFile = false, onChange }: PropertySelectProps): JSX.Element {
  const part = (title: string, prefix: string): JSX.Element | null => {
    const some = known.filter(({ id }) => id.startsWith(prefix))
    if (some.length === 0) return null
    return (
      <optgroup label={title}>
        {prefix === 'file.' && withFile && <option value="file.file">File</option>}
        {some.map((property) => (
          <option key={property.id} value={property.id}>
            {property.label}
          </option>
        ))}
      </optgroup>
    )
  }
  const there = value === '' || value === 'file.file' || known.some(({ id }) => id === value)
  return (
    <select className="select base-select" aria-label={label} value={value} onChange={(event) => onChange(event.target.value)}>
      {none !== undefined && <option value="">{none}</option>}
      {/* What the file names and nothing has any more, such as a formula that was taken out. */}
      {!there && <option value={value}>{nameOf(value)}</option>}
      {part('Properties', 'note.')}
      {part('Formulas', 'formula.')}
      {part('File', 'file.')}
    </select>
  )
}
