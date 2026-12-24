/**
 * SpaceLink — the one sheet of a website that was made of notes. Plain, in the
 * colours and the font of whoever reads it, and without an address in it.
 */
export const SITE_CSS = `:root { color-scheme: light dark; --line: #8885; --soft: #8882; }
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
blockquote { margin: 1rem 0; padding: 0 1rem; border-left: .25rem solid var(--line); }
table { display: block; overflow-x: auto; border-collapse: collapse; }
th, td { padding: .375rem .75rem; border: 1px solid var(--line); }
hr { border: 0; border-top: 1px solid var(--line); }
math[display=block] { overflow-x: auto; margin: 1rem 0; }
.callout, .embed { margin: 1rem 0; padding: .5rem 1rem; border: 1px solid var(--line); border-radius: .375rem; }
.callout { background: var(--soft); }
.callout-title, .embed-title { font-weight: 600; }
.task-list { padding-left: 1.25rem; }
.task-item { list-style: none; }
.task-checkbox { margin: 0 .5em 0 0; }
.footnotes { font-size: .9375rem; }
.left-out { opacity: .75; }
@media print { nav, .skip { display: none; } }
`
