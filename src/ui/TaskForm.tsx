/**
 * SpaceLink — the form of a task, for a new one and for one that is there.
 *
 * An edit changes the fields the person changed and nothing else, as an AI may
 * be writing in the same note. What is typed stays until it is saved: when
 * saving is refused the form stays open, and when the page goes away with the
 * form open its text is there the next time.
 */
import type { FormEvent, JSX, KeyboardEvent as ReactKeyboardEvent } from 'react'
import { useEffect, useId, useRef, useState } from 'react'

import { named } from '../core/names'
import { TEXT_LIMIT, TITLE_LIMIT, descriptionOf, edits, isForPerson, waitsForItself } from '../core/tasks'
import type { Task, TaskPriority, TextEdit } from '../core/tasks'
import { indexNow, linkResolver, useAppStore } from '../state/store'
import type { NotePath } from '../types'
import { keyOf, nameOfKey } from './fileKeys'
import { Icon } from './Icon'
import { Modal } from './Modal'
import { formDraft, keepForm } from './taskDrafts'
import { changeIt, labelsOf, linkTo } from './taskWords'
import { useBoard } from './useBoard'
import type { TaskFormRequest } from './useBoard'

/** What the select says for a name that is not in it. No name can be this. */
const ANOTHER = '\n'

interface Fields {
  title: string
  description: string
  /** Empty: anyone; `user`: the person. */
  owner: string
  /** Typed, when `owner` is `ANOTHER`. */
  name: string
  project: string
  date: string
  time: string
  priority: TaskPriority
  /** Targets of links, as they are in the note. */
  needs: string[]
  /** What is in the field for another one of them, not chosen yet. */
  need: string
  /** A title, as it is in the field. */
  partOf: string
}

const EMPTY: Fields = {
  title: '',
  description: '',
  owner: '',
  name: '',
  project: '',
  date: '',
  time: '',
  priority: 'normal',
  needs: [],
  need: '',
  partOf: '',
}

export interface TaskFormProps {
  request: TaskFormRequest
  onClose(): void
}

export function TaskForm({ request, onClose }: TaskFormProps): JSX.Element {
  const { path: asked, done } = request
  // An AI may rename the task while the form is open: what is typed belongs to it under any name.
  const [key] = useState(() => (asked === undefined ? undefined : keyOf(asked)))
  useAppStore((state) => state.renamed)
  const path = key === undefined ? undefined : nameOfKey(key)
  const { tasks, board, me, resolve } = useBoard()
  const id = useId()
  const labels = labelsOf(tasks.filter((task) => task.path !== path))
  /** Where a link in this task is written; of a new one only the folder counts, and that is one with tasks. */
  const here = path ?? tasks[0]?.path ?? 'Task.md'
  const labelAt = (target: string): string => {
    const at = resolve(target, here)
    return [...labels].find(([, where]) => where === at)?.[0] ?? target
  }

  const [{ start, first }] = useState(() => {
    const task = tasks.find((one) => one.path === path)
    const there = task ? fieldsOf(task, useAppStore.getState().notes.get(task.path)!.content, me, labelAt) : EMPTY
    const kept = formDraft<{ start: Fields; fields: Fields }>(path)
    return { start: kept?.start ?? there, first: kept?.fields ?? there }
  })
  const [fields, setFields] = useState(first)
  const [wrong, setWrong] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const busy = useRef(false)
  const form = useRef<HTMLFormElement>(null)
  const typed = JSON.stringify(fields) !== JSON.stringify(start)

  // After the modal, which takes the focus to itself as it opens.
  useEffect(() => form.current?.querySelector<HTMLElement>('[name="title"]')?.focus({ preventScroll: true }), [])
  useEffect(() => keepForm(path, typed ? { start, fields } : null), [path, typed, start, fields])

  const set = (changed: Partial<Fields>): void => {
    setFields((now) => ({ ...now, ...changed }))
    setWrong(null)
  }

  const finished = (): void => {
    keepForm(path, null)
    onClose()
  }
  const close = async (): Promise<void> => {
    if (busy.current) return
    if (typed) {
      const question = path === undefined ? 'Discard this task?' : 'Discard your changes?'
      const { askConfirm } = useAppStore.getState()
      if (!(await askConfirm(question, { message: 'What you typed is not saved.', confirmLabel: 'Discard', danger: true }))) return
    }
    finished()
  }
  // The modal listens anew for each other function, and this one is new with every key.
  const closing = useRef(close)
  closing.current = close
  const [onModalClose] = useState(() => () => void closing.current())

  /** The task that is called `label`, whatever its capitals. */
  const pathOf = (label: string): NotePath | undefined => {
    const exact = labels.get(label.trim())
    if (exact !== undefined) return exact
    const same = [...labels].filter(([one]) => one.toLowerCase() === label.trim().toLowerCase())
    return same.length === 1 ? same[0]![1] : undefined
  }
  const withNeed = (needs: string[], label: string): string[] | null => {
    const at = pathOf(label)
    if (at === undefined) return null
    const resolve = linkResolver(indexNow())
    return needs.some((target) => resolve(target, here) === at) ? needs : [...needs, linkTo(at, here, resolve)]
  }
  /** Moves what is in the field to the list, when it is a task. */
  const addNeed = (label: string): boolean => {
    const needs = withNeed(fields.needs, label)
    if (needs === null) return false
    set({ needs, need: '' })
    return true
  }

  /** What cannot be saved as it is, said, with the focus where it can be put right. */
  const refuse = (field: string, sentence: string): void => {
    setWrong(sentence)
    form.current?.querySelector<HTMLElement>(`[name="${field}"]`)?.focus()
  }

  const save = async (): Promise<void> => {
    if (busy.current) return
    const title = fields.title.trim()
    if (title === '') return refuse('title', 'Give the task a title.')
    // A new one keeps the whole of it in its text.
    if (path !== undefined && [...title].length > TITLE_LIMIT) {
      return refuse('title', `A title can have at most ${TITLE_LIMIT} characters.`)
    }
    if (fields.description.length > TEXT_LIMIT && fields.description !== start.description) {
      const [most, now] = [TEXT_LIMIT, fields.description.length].map((number) => number.toLocaleString('en'))
      return refuse('description', `The description can have at most ${most} characters. It has ${now}.`)
    }
    const dateField = form.current?.querySelector<HTMLInputElement>('[name="date"]')
    if (dateField?.validity?.badInput) return refuse('date', 'That is not a whole date.')
    if (fields.time !== '' && fields.date === '') return refuse('date', 'Give the day as well as the time.')
    const owner = fields.owner === ANOTHER ? fields.name.trim() : fields.owner
    if (fields.owner === ANOTHER && owner === '') return refuse('name', 'Give the name of who it is for.')
    const needs = fields.need.trim() === '' ? fields.needs : withNeed(fields.needs, fields.need)
    if (needs === null) return refuse('need', `No task is called "${fields.need.trim()}".`)
    const resolve = linkResolver(indexNow())
    let partOf: string | null | undefined
    if (path === undefined || fields.partOf !== start.partOf) {
      const at = fields.partOf.trim() === '' ? null : pathOf(fields.partOf)
      if (at === undefined) return refuse('partOf', `No task is called "${fields.partOf.trim()}".`)
      partOf = at && linkTo(at, here, resolve)
    }
    const round = waitsForItself(tasks, path ?? null, { title, needs, partOf }, resolve)
    if (round !== null && (needs.join('\n') !== start.needs.join('\n') || partOf !== undefined)) return refuse('need', round)
    const due = fields.date === '' ? null : `${fields.date}${fields.time === '' ? '' : `T${fields.time}`}`

    busy.current = true
    setSaving(true)
    let saved: NotePath | null
    try {
      if (path === undefined) {
        const { description, priority } = fields
        const project = fields.project.trim()
        saved = await useAppStore.getState().createTask({ title, description, owner, project, priority, due, needs, partOf })
      } else {
        const changed: TextEdit[] = []
        if (fields.title !== start.title) changed.push(edits.setTitle(title))
        if (fields.description !== start.description) changed.push(edits.setDescription(start.description, fields.description))
        if (fields.owner !== start.owner || fields.name !== start.name) changed.push(edits.setField('owner', owner))
        if (fields.project !== start.project) changed.push(edits.setField('project', fields.project))
        if (fields.date !== start.date || fields.time !== start.time) changed.push(edits.setField('due', due))
        if (fields.priority !== start.priority) {
          changed.push(edits.setField('priority', fields.priority === 'normal' ? null : fields.priority))
        }
        if (needs.join('\n') !== start.needs.join('\n')) changed.push(edits.setField('needs', needs))
        if (partOf !== undefined) changed.push(edits.setField('part_of', partOf))
        saved = (await changeIt(path, title, edits.together(...changed))) ? path : null
      }
    } finally {
      busy.current = false
      setSaving(false)
    }
    // Why it was not has been said; the text stays.
    if (saved === null) return
    finished()
    done?.(saved)
  }

  const owners = [...new Set([...(fields.owner !== ANOTHER ? [fields.owner] : []), start.owner, ...board.owners])].filter(
    (name) => name !== '' && name !== 'user' && name !== ANOTHER,
  )
  const projects = [...new Set(tasks.flatMap(({ project }) => project ?? []))].sort()
  const choices = [...labels.keys()]
  const submit = (event?: FormEvent): void => {
    event?.preventDefault()
    void save()
  }
  const field = (name: string) => ({ id: `${id}-${name}`, name, className: 'input' })

  return (
    <Modal
      open
      title={path === undefined ? 'New task' : 'Edit task'}
      width={560}
      onClose={onModalClose}
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={onModalClose}>
            Cancel
          </button>
          <button type="submit" form={id} className="btn btn-primary" disabled={saving}>
            {path === undefined ? 'Create task' : 'Save'}
          </button>
        </>
      }
    >
      <form
        ref={form}
        id={id}
        className="task-form"
        noValidate
        onSubmit={submit}
        onKeyDown={(event: ReactKeyboardEvent) => {
          if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) submit(event as unknown as FormEvent)
        }}
      >
        <div className="task-field is-wide">
          <label htmlFor={`${id}-title`}>Title</label>
          <input {...field('title')} autoComplete="off" value={fields.title} onChange={(event) => set({ title: event.target.value })} />
        </div>
        <div className="task-field is-wide">
          <label htmlFor={`${id}-description`}>Description</label>
          <textarea
            {...field('description')}
            rows={4}
            value={fields.description}
            onChange={(event) => set({ description: event.target.value })}
          />
        </div>
        <div className="task-field">
          <label htmlFor={`${id}-owner`}>For</label>
          <select {...field('owner')} className="select" value={fields.owner} onChange={(event) => set({ owner: event.target.value })}>
            <option value="">Anyone</option>
            <option value="user">Me</option>
            {owners.map((name) => (
              <option key={name} value={name}>
                {named(name)}
              </option>
            ))}
            <option value={ANOTHER}>Another name…</option>
          </select>
          {fields.owner === ANOTHER && (
            <input {...field('name')} aria-label="Name" placeholder="Claude" autoComplete="off" value={fields.name} onChange={(event) => set({ name: event.target.value })} />
          )}
        </div>
        <div className="task-field">
          <label htmlFor={`${id}-project`}>Project</label>
          <input {...field('project')} list={`${id}-projects`} autoComplete="off" value={fields.project} onChange={(event) => set({ project: event.target.value })} />
          <datalist id={`${id}-projects`}>
            {projects.map((name) => (
              <option key={name} value={name} />
            ))}
          </datalist>
        </div>
        <div className="task-field">
          <label htmlFor={`${id}-date`}>Due</label>
          <div className="task-when">
            <input {...field('date')} type="date" value={fields.date} onChange={(event) => set({ date: event.target.value })} />
            <input {...field('time')} type="time" aria-label="Time" value={fields.time} onChange={(event) => set({ time: event.target.value })} />
          </div>
        </div>
        <div className="task-field">
          <label htmlFor={`${id}-priority`}>Priority</label>
          <select {...field('priority')} className="select" value={fields.priority} onChange={(event) => set({ priority: event.target.value as TaskPriority })}>
            <option value="high">High</option>
            <option value="normal">Normal</option>
            <option value="low">Low</option>
          </select>
        </div>
        <div className="task-field is-wide">
          <label htmlFor={`${id}-need`}>Has to wait for</label>
          {fields.needs.length > 0 && (
            <ul className="task-needs" role="list">
              {fields.needs.map((target) => (
                <li key={target}>
                  <span>{labelAt(target)}</span>
                  <button
                    type="button"
                    className="btn btn-ghost"
                    aria-label={`Do not wait for "${labelAt(target)}"`}
                    onClick={() => {
                      set({ needs: fields.needs.filter((one) => one !== target) })
                      form.current?.querySelector<HTMLElement>('[name="need"]')?.focus()
                    }}
                  >
                    <Icon name="close" size={12} />
                  </button>
                </li>
              ))}
            </ul>
          )}
          <input
            {...field('need')}
            list={`${id}-tasks`}
            autoComplete="off"
            placeholder={fields.needs.length === 0 ? 'Another task' : 'And another task'}
            value={fields.need}
            onChange={(event) => {
              const need = event.target.value
              // Chosen from the list rather than typed: then it is that one, and not the start of another.
              const how = (event.nativeEvent as Partial<InputEvent>).inputType
              const chosen = (how === undefined || how === 'insertReplacementText') && labels.has(need)
              if (!chosen || !addNeed(need)) set({ need })
            }}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' || event.ctrlKey || event.metaKey || fields.need.trim() === '') return
              event.preventDefault()
              if (!addNeed(fields.need)) refuse('need', `No task is called "${fields.need.trim()}".`)
            }}
          />
        </div>
        <div className="task-field is-wide">
          <label htmlFor={`${id}-partOf`}>Part of</label>
          <input {...field('partOf')} list={`${id}-tasks`} autoComplete="off" placeholder="A bigger task" value={fields.partOf} onChange={(event) => set({ partOf: event.target.value })} />
        </div>
        <datalist id={`${id}-tasks`}>
          {choices.map((label) => (
            <option key={label} value={label} />
          ))}
        </datalist>
        <p className="task-wrong" role="alert">
          {wrong}
        </p>
      </form>
    </Modal>
  )
}

function fieldsOf(task: Task, content: string, me: string, labelAt: (target: string) => string): Fields {
  return {
    ...EMPTY,
    title: task.title,
    description: descriptionOf(content),
    owner: task.owner === null ? '' : isForPerson(task.owner, me) ? 'user' : task.owner,
    project: task.project ?? '',
    date: task.due?.date ?? '',
    time: task.due?.time ?? '',
    priority: task.priority,
    needs: task.needs,
    partOf: task.partOf === null ? '' : labelAt(task.partOf),
  }
}

export default TaskForm
