/** SpaceLink — the signs of the toolbar that the shared set does not have. Drawn like those in `Icon.tsx`. */
import type { JSX, ReactNode } from 'react'

import { Icon } from '../Icon'
import type { IconName } from '../Icon'

const OWN = {
  undo: <path d="M8.5 5 4 9.5 8.5 14M4.5 9.5h9.3a5.2 5.2 0 0 1 0 10.4H9" />,
  redo: <path d="M15.5 5 20 9.5 15.5 14M19.5 9.5h-9.3a5.2 5.2 0 0 0 0 10.4H15" />,
  minus: <path d="M5 12h14" />,
  fit: <path d="M4 9V6a2 2 0 0 1 2-2h3M15 4h3a2 2 0 0 1 2 2v3M20 15v3a2 2 0 0 1-2 2h-3M9 20H6a2 2 0 0 1-2-2v-3M9 10h6v4H9z" />,
  lock: (
    <>
      <rect x="5.5" y="10.5" width="13" height="9.5" rx="2" />
      <path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5" />
    </>
  ),
  unlock: (
    <>
      <rect x="5.5" y="10.5" width="13" height="9.5" rx="2" />
      <path d="M8.5 10.5V7.5a3.5 3.5 0 0 1 6.7-1.4" />
    </>
  ),
  group: <path strokeDasharray="3.2 2.6" d="M5.5 4.5h13a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-13a1 1 0 0 1-1-1v-13a1 1 0 0 1 1-1z" />,
  card: <path d="M5.5 5h13A1.5 1.5 0 0 1 20 6.5v11a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 17.5v-11A1.5 1.5 0 0 1 5.5 5zM8 10h8M8 14h5" />,
} satisfies Record<string, ReactNode>

export type SignName = keyof typeof OWN | IconName

export function Sign({ name }: { name: SignName }): JSX.Element {
  if (!Object.hasOwn(OWN, name)) return <Icon name={name as IconName} size={17} />
  return (
    <svg className="icon" width={17} height={17} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      {OWN[name as keyof typeof OWN]}
    </svg>
  )
}
