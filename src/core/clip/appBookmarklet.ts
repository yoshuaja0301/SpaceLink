/**
 * SpaceLink — the bookmark that hands a page to the desktop app.
 *
 * As `bookmarklet.ts`, but the app is reached through `spacelink://`, which the
 * system hands over as one argument of a program. Windows cuts long ones, so it
 * takes the selection as plain text, and more than fits goes to the clipboard,
 * where the page allows that.
 */

/** In characters, all of it. */
const MAX_LINK = 2_000

/** `s` ends the loop: with no title and no address left, the rest always fits. */
export function appBookmarklet(): string {
  const code = `(()=>{const d=document,t=String(getSelection()).trim(),u=location.href;
const p=(s,o)=>'spacelink://clip?'+new URLSearchParams({title:d.title.slice(0,s),...(encodeURIComponent(u).length<=1200&&{url:u}),...o});
let q=p(300,{text:t});
if(!t||q.length>${MAX_LINK}){
const w=t||(d.querySelector('article,main,[role=main]')||d.body).innerText,c=navigator.clipboard;
if(c)c.writeText(w).catch(()=>{});else if(t)d.execCommand('copy');
let s=300;do{q=p(s,{cut:'1'});s=s>>1}while(q.length>${MAX_LINK}&&s)}
location.href=q})()`
  return `javascript:${encodeURIComponent(code)}`
}
