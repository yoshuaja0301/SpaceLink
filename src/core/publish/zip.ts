/**
 * SpaceLink — a zip of files as they are.
 *
 * Nothing is compressed: pictures are already, and pages are small. All files
 * have the same date, so that the same notes give the same zip and nobody can
 * read in it when they were written.
 */

export interface ZipFile {
  /** With `/` between folders. */
  name: string
  data: Blob
}

/** Beyond these a zip needs another form, which not every program reads. */
const MAX_FILES = 0xffff
const MAX_SIZE = 0xffffffff

/** The 1st of January 1980, the first day a zip knows. */
const DATE = 0x0021
/** Names are UTF-8. */
const FLAGS = 0x0800

const TABLE = Uint32Array.from({ length: 256 }, (_, start) => {
  let value = start
  for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? (value >>> 1) ^ 0xedb88320 : value >>> 1
  return value
})

export function crc32(bytes: Uint8Array): number {
  let value = 0xffffffff
  for (let i = 0; i < bytes.length; i += 1) value = TABLE[(value ^ bytes[i]!) & 0xff]! ^ (value >>> 8)
  return (value ^ 0xffffffff) >>> 0
}

/** Numbers of two or four bytes, one after the other, and then `text`. */
function record(numbers: readonly [value: number, bytes: 2 | 4][], text: Uint8Array): Uint8Array<ArrayBuffer> {
  const size = numbers.reduce((sum, [, bytes]) => sum + bytes, 0)
  const out = new Uint8Array(size + text.length)
  const view = new DataView(out.buffer)
  let at = 0
  for (const [value, bytes] of numbers) {
    if (bytes === 2) view.setUint16(at, value, true)
    else view.setUint32(at, value, true)
    at += bytes
  }
  out.set(text, size)
  return out
}

/** One file is in memory at a time; the rest stays wherever the browser keeps a `Blob`. */
export async function zipOf(files: AsyncIterable<ZipFile> | Iterable<ZipFile>): Promise<Blob> {
  const parts: BlobPart[] = []
  const list: BlobPart[] = []
  const names = new Set<string>()
  let size = 0
  let listSize = 0
  for await (const { name, data } of files) {
    if (names.has(name)) throw new Error(`Two files are called "${name}".`)
    names.add(name)
    const text = new TextEncoder().encode(name)
    const sum = crc32(new Uint8Array(await data.arrayBuffer()))
    // What both the start of a file and its line in the list say.
    const about: [number, 2 | 4][] = [
      [FLAGS, 2],
      [0, 2],
      [0, 2],
      [DATE, 2],
      [sum, 4],
      [data.size, 4],
      [data.size, 4],
      [text.length, 2],
      [0, 2],
    ]
    const start = record([[0x04034b50, 4], [20, 2], ...about], text)
    const line = record([[0x02014b50, 4], [20, 2], [20, 2], ...about, [0, 2], [0, 2], [0, 2], [0, 4], [size, 4]], text)
    parts.push(start, data)
    list.push(line)
    size += start.length + data.size
    listSize += line.length
    if (names.size > MAX_FILES || size + listSize > MAX_SIZE || text.length > 0xffff) {
      throw new Error('This is too large for one zip.')
    }
  }
  const end = record(
    [[0x06054b50, 4], [0, 2], [0, 2], [names.size, 2], [names.size, 2], [listSize, 4], [size, 4], [0, 2]],
    new Uint8Array(),
  )
  return new Blob([...parts, ...list, end], { type: 'application/zip' })
}
