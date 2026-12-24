import { crc32, zipOf } from './zip'

const bytes = async (blob: Blob): Promise<Uint8Array> => new Uint8Array(await blob.arrayBuffer())

describe('a zip', () => {
  it('has the sum that others count as well', () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926)
    expect(crc32(new Uint8Array())).toBe(0)
  })

  it('holds the files as they are, under their names', async () => {
    const zip = await zipOf([
      { name: 'ü/a.txt', data: new Blob(['hello']) },
      { name: 'b', data: new Blob([]) },
    ])
    const all = await bytes(zip)
    const view = new DataView(all.buffer)
    const end = all.length - 22
    expect(view.getUint32(end, true)).toBe(0x06054b50)
    expect(view.getUint16(end + 10, true)).toBe(2)
    const list = view.getUint32(end + 16, true)
    expect(view.getUint32(list, true)).toBe(0x02014b50)
    expect(view.getUint16(list + 8, true)).toBe(0x0800)
    const length = view.getUint16(list + 28, true)
    expect(new TextDecoder().decode(all.slice(list + 46, list + 46 + length))).toBe('ü/a.txt')
    const start = view.getUint32(list + 42, true) + 30 + length
    expect(new TextDecoder().decode(all.slice(start, start + 5))).toBe('hello')
    expect(zip.type).toBe('application/zip')
  })

  it('can be empty, and has no name twice', async () => {
    expect((await bytes(await zipOf([]))).length).toBe(22)
    const file = { name: 'a', data: new Blob(['x']) }
    await expect(zipOf([file, file])).rejects.toThrow('"a"')
  })
})
