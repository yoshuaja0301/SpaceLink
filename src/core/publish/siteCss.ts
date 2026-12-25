/**
 * SpaceLink — the one sheet of a website that was made of notes. Plain, in the
 * colours and the font of whoever reads it, and without an address in it.
 */
export const SITE_CSS = `:root { color-scheme: light dark; --line: #8885; --soft: #8882;
  --comment: #66627a; --keyword: #7a3bd0; --string: #1c6e45; --number: #a04b00; --function: #1c5fa8; --type: #0b6b78;
  --property: #93316b; --tag: #b3312a; --operator: #5d5a6b; --meta: #7a5700; --inserted: #1f7a4d; --deleted: #c3352b; }
@media (prefers-color-scheme: dark) { :root {
  --comment: #9a96ab; --keyword: #c9a4ff; --string: #8ddba9; --number: #f2ae72; --function: #82bbf5; --type: #6fd0dc;
  --property: #f0a3cd; --tag: #ff958d; --operator: #b9b6c8; --meta: #dcc070; --inserted: #6ddba0; --deleted: #ff7b72; } }
* { box-sizing: border-box; }
body { margin: 0 auto; max-width: 72rem; padding: 1rem; display: flex; flex-wrap: wrap; gap: 2rem;
  font: 1.0625rem/1.6 system-ui, sans-serif; }
nav { flex: 1 1 13rem; max-width: 18rem; font-size: .9375rem; }
nav ul { list-style: none; margin: .5rem 0; padding: 0 0 0 .75rem; }
nav .site { font-weight: 600; }
nav [aria-current] { font-weight: 600; text-decoration: none; }
main { flex: 999 1 24rem; min-width: 0; overflow-wrap: break-word; }
.skip { position: absolute; left: -999rem; }
.skip:focus { left: 1rem; top: 1rem; padding: .5rem 1rem; background: Canvas; }
h1, h2, h3, h4, h5, h6 { line-height: 1.25; }
img, video { max-width: 100%; height: auto; }
audio { max-width: 100%; }
pre { overflow-x: auto; padding: .75rem 1rem; background: var(--soft); border-radius: .375rem; }
code { font-family: ui-monospace, monospace; font-size: .9em; }
blockquote { margin: 1rem 0; padding: 0 1rem; border-inline-start: .25rem solid var(--line); }
table { display: block; overflow-x: auto; border-collapse: collapse; text-align: start; }
th, td { padding: .375rem .75rem; border: 1px solid var(--line); }
hr { border: 0; border-top: 1px solid var(--line); }
math[display=block] { overflow-x: auto; margin: 1rem 0; }
.callout, .embed { margin: 1rem 0; padding: .5rem 1rem; border: 1px solid var(--line); border-radius: .375rem; }
.callout { background: var(--soft); }
.callout-title, .embed-title { font-weight: 600; }
.task-list { padding-inline-start: 1.25rem; }
.task-item { list-style: none; }
.task-checkbox { margin: 0; margin-inline-end: .5em; }
.task-sign { display: inline-block; width: 1.2em; margin-inline-end: .4em; border: 1px solid; border-radius: .2em;
  font: 700 .8em/1.2 system-ui, sans-serif; text-align: center; }
pre { direction: ltr; }
code { unicode-bidi: isolate; }
.tok-comment { color: var(--comment); } .tok-keyword { color: var(--keyword); } .tok-string { color: var(--string); } .tok-number { color: var(--number); } .tok-function { color: var(--function); }
.tok-type { color: var(--type); } .tok-property { color: var(--property); } .tok-tag { color: var(--tag); } .tok-operator { color: var(--operator); } .tok-meta { color: var(--meta); }
.tok-inserted { color: var(--inserted); } .tok-deleted { color: var(--deleted); }
.diagram { margin: 1rem 0; }
.diagram picture { display: block; overflow-x: auto; }
.diagram img { display: block; margin: 0 auto; }
.is-wide img { min-width: 26rem; }
.is-very-wide img { min-width: 44rem; }
.diagram-links { display: flex; flex-wrap: wrap; gap: 0 1rem; margin: .5rem 0 0; padding: 0; list-style: none; font-size: .9375rem; }
@media (pointer: coarse) { .diagram-links a { display: inline-block; line-height: 2.5rem; } }
.footnotes { font-size: .9375rem; }
.left-out { opacity: .75; }
@media print { nav, .skip { display: none; } }
`
