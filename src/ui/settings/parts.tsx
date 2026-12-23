/** The section and the row of the settings, for the modal and for the sections packs add to it. */
import type { JSX, ReactNode } from 'react'
import { useId } from 'react'

export function Section({ title, children }: { title: string; children: ReactNode }): JSX.Element {
  const headingId = useId()
  return (
    <section aria-labelledby={headingId}>
      <h3 className="settings-section" id={headingId}>
        {title}
      </h3>
      {children}
    </section>
  )
}

export interface RowProps {
  label: string
  description?: string
  /** Id of the control this row labels; omit for a group of controls. */
  htmlFor?: string
  /** Accessible name for the control container when it holds several controls. */
  group?: string
  children: ReactNode
}

export function Row({ label, description, htmlFor, group, children }: RowProps): JSX.Element {
  return (
    <div className="settings-row">
      <div className="settings-row-label">
        {htmlFor === undefined ? <span>{label}</span> : <label htmlFor={htmlFor}>{label}</label>}
        {description !== undefined && <div className="settings-row-description">{description}</div>}
      </div>
      <div className="settings-row-control" role={group === undefined ? undefined : 'group'} aria-label={group}>
        {children}
      </div>
    </div>
  )
}
