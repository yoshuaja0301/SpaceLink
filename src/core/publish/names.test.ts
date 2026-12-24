import { fileNames, freeNames, pageNames, relativeAddress, siteName } from './names'

describe('the names on a website', () => {
  it.each([
    ['Raised beds!', 'raised-beds'],
    ['Über Größe', 'über-größe'],
    ['日本 語', '日本-語'],
    ['e\u0301te\u0301', 'été'],
    ['.hidden..name', 'hidden-name'],
    ['../../etc', 'etc'],
    ['🌱', 'page'],
    ['CON', 'con-'],
    ['Lpt1', 'lpt1-'],
    ['COM¹', 'com¹-'],
    ['Index', 'index-'],
    ['site', 'site-'],
    ['x'.repeat(200), 'x'.repeat(80)],
    [`${'x'.repeat(79)} y`, 'x'.repeat(79)],
  ])('%s becomes %s', (name, expected) => {
    expect(siteName(name)).toBe(expected)
  })

  it('stay short enough for a disk, in any script', () => {
    expect(new TextEncoder().encode(siteName('𠀀'.repeat(100))).length).toBeLessThanOrEqual(240)
    expect(siteName('𠀀'.repeat(100))).not.toMatch(/\p{Surrogate}/u)
  })

  it('leave room for the folder that Windows unpacks them in', () => {
    const part = 'A folder with quite a long name, as people do give them, for one year'
    const deep = Array.from({ length: 6 }, (_, i) => `${part} ${i}`).join('/')
    const paths = [`${deep}/${part} one.md`, `${deep}/${part} two.md`, `${deep}/x.md`, `${part}/${part}.md`]
    const names = pageNames(paths, '', null)
    for (const name of names.values()) expect(name.length).toBeLessThanOrEqual(170)
    expect(new Set(names.values()).size).toBe(paths.length)
    // Notes of one folder stay in one folder, and what fits is as it was.
    expect(new Set(paths.slice(0, 3).map((path) => names.get(path)!.replace(/[^/]*$/, ''))).size).toBe(1)
    expect(names.get(paths[3]!)).toBe(`${siteName(part)}/${siteName(part)}.html`)
  })

  it('are each there once, and never in the way of the files', () => {
    const paths = ['G/A b.md', 'G/a-b.md', 'G/A.B.md', 'G/Files/x.md', 'G/Start.md', 'G/index.md']
    expect(Object.fromEntries(pageNames(paths, 'G', 'G/Start.md'))).toEqual({
      'G/A b.md': 'a-b.html',
      'G/A.B.md': 'a-b-2.html',
      'G/a-b.md': 'a-b-3.html',
      'G/Files/x.md': 'files-/x.html',
      'G/Start.md': 'index.html',
      'G/index.md': 'index-.html',
    })
    expect(new Set(pageNames(paths, '', null).values()).size).toBe(paths.length)
    expect([...fileNames(['Secret/a b.PNG', 'a b.png', 'c']).values()].sort()).toEqual([
      'files/a-b-2.png',
      'files/a-b.png',
      'files/c',
    ])
  })

  it('are not the same to a disk that does not tell letters apart', () => {
    const paths = ['Straße', 'Strasse', 'Stra\u1e9ee', 'ς', 'Σ', 'µ', 'μ', 'ſ', 's', 'ı', 'i', 'ﬁ', 'fi']
    const all = [pageNames(paths.map((name) => `${name}.md`), '', null), fileNames(paths.map((name) => `${name}.png`))]
    for (const names of all) expect(new Set([...names.values()].map((name) => name.toUpperCase())).size).toBe(paths.length)
  })

  it('are found in time when one is there very often', () => {
    const free = freeNames('a-3')
    const before = performance.now()
    const names = Array.from({ length: 50_000 }, () => free('a'))
    expect(performance.now() - before).toBeLessThan(2000)
    expect(names.slice(0, 4)).toEqual(['a', 'a-2', 'a-4', 'a-5'])
    expect(new Set(names).size).toBe(50_000)
  })

  it('lead from one page to another in whatever folder the website lies', () => {
    expect(relativeAddress('a/b/c.html', 'a/d.html')).toBe('../d.html')
    expect(relativeAddress('a/b.html', 'a/b.html')).toBe('b.html')
    expect(relativeAddress('index.html', 'über/a?.html')).toBe('%C3%BCber/a%3F.html')
  })
})
