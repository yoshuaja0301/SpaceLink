/**
 * SpaceLink — the bookmark that hands a page to the clipper.
 *
 * It runs in the page somebody wants to keep, and so in the hands of that page,
 * which can change everything it calls. Therefore it carries the address of this
 * server and nothing else: no key, no name of a vault. What it sends goes behind
 * the `#`, which a browser gives to no server.
 */

/** Longer than this, the text is cut in half until it fits: a browser opens no longer address. */
const MAX_QUERY = 900_000

/** What the clipper reads: the rest of a page is often most of it, and would push out its text. */
const KEPT = 'href|src|srcset|alt|start|colspan|rowspan|hidden|aria-hidden|role|width|height|data-src|data-original|data-lazy-src|data-srcset|data-lazy-srcset'

/**
 * The copy is made in a document without a window, which loads no picture and
 * starts nothing. Of `class` and `style` it keeps what names the language of a
 * piece of code or hides something.
 *
 * `address` is that of the app, without `#`: `location.origin + location.pathname`.
 * `n&&` ends the loop for a page whose title alone is too long to fit.
 */
export function bookmarkletFor(address: string): string {
  const code = `(()=>{const s=getSelection(),d=document,x=d.implementation.createHTMLDocument('');let b=x.body;
for(let i=0;i<s.rangeCount;i++)b.append(s.getRangeAt(i).cloneContents());
if(!b.innerHTML.trim())b=x.importNode(d.querySelector('article,main,[role=main]')||d.body,true);
b.querySelectorAll('script,style,noscript,template,iframe,svg,nav').forEach(e=>e.remove());
b.querySelectorAll('*').forEach(e=>{for(const{name:a,value:v}of[...e.attributes])
if(!/^(?:${KEPT})$/.test(a)&&!(/^(?:class|style)$/.test(a)&&/lang|none/i.test(v))||/^data:/i.test(v))e.removeAttribute(a)});
const h=(d.querySelector('base[href]')?'<base href="'+d.baseURI+'">':'')+b.innerHTML.trim();
const t=d.title.slice(0,300),u=location.href.length>2000?'':location.href;
let n=200000,q;do{q=new URLSearchParams({title:t,url:u,html:h.slice(0,n),...(h.length>n&&{cut:'1'})})+'';n=n>>1}while(n&&q.length>${MAX_QUERY});
window.open(${JSON.stringify(address)}+'#/clip?'+q,'_blank','noopener')})()`
  // A browser undoes every `%` in such an address before it runs it.
  return `javascript:${encodeURIComponent(code)}`
}
