/**
 * SpaceLink — the languages of code that get colours: in the editor, in the
 * reading view and on a website, each fetched when a note first has it.
 *
 * This file brings CodeMirror with it. What belongs to the first download may
 * only `import()` it, as `colour.ts` does for the reading view.
 */

import { LanguageDescription, LanguageSupport, StreamLanguage } from '@codemirror/language'
import type { StreamParser } from '@codemirror/language'

const language = (name: string, alias: string, load: () => Promise<LanguageSupport>): LanguageDescription =>
  LanguageDescription.of({ name, alias: alias.split(' ').filter(Boolean), load })

/**
 * One of CodeMirror's older modes, which read line by line. Their types come from
 * a package with nothing but the types, whose private fields differ in name only.
 */
const older = (name: string, alias: string, load: () => Promise<unknown>): LanguageDescription =>
  language(name, alias, async () =>
    new LanguageSupport(StreamLanguage.define((await load()) as StreamParser<unknown>)),
  )

const clike = () => import('@codemirror/legacy-modes/mode/clike')
const script = (options: { jsx?: boolean; typescript?: boolean }) => async () =>
  (await import('@codemirror/lang-javascript')).javascript(options)

/** By name. The name itself counts as well, in small letters. */
export const LANGUAGES: readonly LanguageDescription[] = [
  // JSX is no other language: what is JavaScript reads the same with it.
  language('JavaScript', 'js jsx mjs cjs node ecmascript', script({ jsx: true })),
  // In TypeScript it is, as `<T>x` is a cast without it.
  language('TypeScript', 'ts mts cts', script({ typescript: true })),
  language('TSX', '', script({ typescript: true, jsx: true })),
  language('HTML', 'htm xhtml', async () => (await import('@codemirror/lang-html')).html()),
  language('CSS', '', async () => (await import('@codemirror/lang-css')).css()),
  language('SCSS', '', async () => (await import('@codemirror/lang-sass')).sass()),
  language('Sass', '', async () => (await import('@codemirror/lang-sass')).sass({ indented: true })),
  language('Less', '', async () => (await import('@codemirror/lang-less')).less()),
  language('JSON', 'json5 jsonc jsonl geojson webmanifest', async () => (await import('@codemirror/lang-json')).json()),
  language('YAML', 'yml', async () => (await import('@codemirror/lang-yaml')).yaml()),
  language('XML', 'svg rss atom xsd xsl xslt plist', async () => (await import('@codemirror/lang-xml')).xml()),
  language('Markdown', 'md mkd', async () => (await import('@codemirror/lang-markdown')).markdown()),
  language('Python', 'py python3 py3', async () => (await import('@codemirror/lang-python')).python()),
  language('Rust', 'rs', async () => (await import('@codemirror/lang-rust')).rust()),
  language('Go', 'golang', async () => (await import('@codemirror/lang-go')).go()),
  language('Java', '', async () => (await import('@codemirror/lang-java')).java()),
  language('C++', 'cpp cxx cc hpp hxx hh h++', async () => (await import('@codemirror/lang-cpp')).cpp()),
  // `plain`: a piece of PHP in a note mostly begins without `<?php`.
  language('PHP', '', async () => (await import('@codemirror/lang-php')).php({ plain: true })),
  language('SQL', 'sqlite mysql mariadb postgres postgresql pgsql plsql mssql tsql', async () => (await import('@codemirror/lang-sql')).sql()),
  older('C', 'h', async () => (await clike()).c),
  older('C#', 'cs csharp', async () => (await clike()).csharp),
  older('Kotlin', 'kt kts', async () => (await clike()).kotlin),
  older('Scala', '', async () => (await clike()).scala),
  older('Dart', '', async () => (await clike()).dart),
  older('Objective-C', 'objc objectivec', async () => (await clike()).objectiveC),
  older('Shell', 'sh bash zsh ksh console shellscript shell-session', async () => (await import('@codemirror/legacy-modes/mode/shell')).shell),
  older('PowerShell', 'ps1 pwsh posh', async () => (await import('@codemirror/legacy-modes/mode/powershell')).powerShell),
  older('TOML', '', async () => (await import('@codemirror/legacy-modes/mode/toml')).toml),
  older('Properties', 'ini cfg conf dotenv env editorconfig', async () => (await import('@codemirror/legacy-modes/mode/properties')).properties),
  older('Ruby', 'rb', async () => (await import('@codemirror/legacy-modes/mode/ruby')).ruby),
  older('Dockerfile', 'docker containerfile', async () => (await import('@codemirror/legacy-modes/mode/dockerfile')).dockerFile),
  older('Nginx', '', async () => (await import('@codemirror/legacy-modes/mode/nginx')).nginx),
  older('Diff', 'patch', async () => (await import('@codemirror/legacy-modes/mode/diff')).diff),
  older('Lua', '', async () => (await import('@codemirror/legacy-modes/mode/lua')).lua),
  older('Swift', '', async () => (await import('@codemirror/legacy-modes/mode/swift')).swift),
  older('R', '', async () => (await import('@codemirror/legacy-modes/mode/r')).r),
  older('Perl', 'pl', async () => (await import('@codemirror/legacy-modes/mode/perl')).perl),
  older('Haskell', 'hs', async () => (await import('@codemirror/legacy-modes/mode/haskell')).haskell),
  older('Julia', 'jl', async () => (await import('@codemirror/legacy-modes/mode/julia')).julia),
  older('Clojure', 'clj cljs edn', async () => (await import('@codemirror/legacy-modes/mode/clojure')).clojure),
  older('Groovy', 'gradle', async () => (await import('@codemirror/legacy-modes/mode/groovy')).groovy),
  older('LaTeX', 'tex', async () => (await import('@codemirror/legacy-modes/mode/stex')).stex),
  older('MATLAB', 'octave', async () => (await import('@codemirror/legacy-modes/mode/octave')).octave),
  older('CMake', '', async () => (await import('@codemirror/legacy-modes/mode/cmake')).cmake),
  older('Protobuf', 'proto', async () => (await import('@codemirror/legacy-modes/mode/protobuf')).protobuf),
  older('HTTP', '', async () => (await import('@codemirror/legacy-modes/mode/http')).http),
]

/** The word that says the language: `ts title="a.ts"`, `js{1,3}`, `{.python}`, `language-css`, `ts:src/a.ts`. */
const LANGUAGE_WORD = /^\s*(?:\{\s*\.)?(?:lang(?:uage)?-)?([^\s{}:,]+)/i

/**
 * The language of a fence, from what stands behind its ```; null when there is
 * none or it has no colours here. `load()` fetches it, and then `support` holds it.
 *
 * Fits `codeLanguages` of CodeMirror's `markdown()` as it is.
 */
export function languageFor(info: string): LanguageDescription | null {
  const word = LANGUAGE_WORD.exec(info)?.[1]?.toLowerCase()
  return (word && LANGUAGES.find((one) => one.alias.includes(word))) || null
}
