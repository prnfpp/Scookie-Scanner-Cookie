import { existsSync, readFileSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { token } from './filtri.js';

/**
 * Livello interattivo del rapporto: stesso documento di report.html (stesso codice di generazione), con in più
 * una barra di filtri, le tabelle ordinabili, le schede con le prove ripiegate, le immagini incorporate.
 * Nessuna risorsa esterna: un file solo, utilizzabile offline.
 */

export interface FacetOption {
  value: string;
  label: string;
  count: number;
}
export interface FacetGroup {
  /** Nome dell'attributo data-* (data-sites, data-companies…). */
  key: 'sites' | 'companies' | 'scenarios' | 'severity' | 'audience';
  title: string;
  options: FacetOption[];
}

const esc = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function toolbarHtml(groups: FacetGroup[], total: number): string {
  const shown = groups.filter((g) => g.options.length > 1 || g.key === 'severity');
  return `<div id="filtri" class="toolbar" role="search" aria-label="Filtri delle schede">
<div class="tb-row"><strong>Filtra le schede</strong> <span class="muted">(per ogni gruppo si possono scegliere più voci; i gruppi si combinano)</span> <span id="filtri-n" class="muted" aria-live="polite">${total} ${total === 1 ? 'scheda' : 'schede'} su ${total}</span> <button type="button" id="filtri-azzera">Azzera i filtri</button></div>
${shown
  .map(
    (g) =>
      `<fieldset class="tb-group"><legend>${esc(g.title)}</legend>${g.options
        .map((o) => `<label class="chip"><input type="checkbox" data-group="${g.key}" value="${esc(o.value)}"> ${esc(o.label)} <span class="muted">(${o.count})</span></label>`)
        .join('')}</fieldset>`,
  )
  .join('')}
</div>`;
}

export const INTERACTIVE_CSS = `
.toolbar{position:sticky;top:0;z-index:10;background:var(--bg);border:1px solid var(--line);border-radius:8px;padding:8px 12px;margin:0 0 16px;box-shadow:0 2px 6px rgba(0,0,0,.08);font-size:13px}
.toolbar .tb-row{display:flex;gap:12px;align-items:center;flex-wrap:wrap;margin-bottom:4px}.toolbar button{font:inherit;padding:2px 10px;border:1px solid var(--line);border-radius:6px;background:var(--alt);cursor:pointer}
.tb-group{border:0;padding:0;margin:2px 0;display:flex;flex-wrap:wrap;gap:4px 10px;align-items:center}.tb-group legend{float:left;font-weight:600;margin-right:10px;padding:0;min-width:70px}
.chip{display:inline-flex;gap:4px;align-items:center;border:1px solid var(--line);border-radius:12px;padding:1px 8px;background:var(--alt);cursor:pointer}.chip:has(input:checked){background:#e8f0fe;border-color:var(--bassa)}
.f-hide{display:none!important}
table.sortable th{cursor:pointer;user-select:none;position:relative;padding-right:16px}table.sortable th::after{content:"↕";position:absolute;right:4px;color:var(--muted);font-size:11px}table.sortable th[aria-sort=ascending]::after{content:"▲"}table.sortable th[aria-sort=descending]::after{content:"▼"}
details.sec>summary{cursor:pointer;list-style:none}details.sec>summary::-webkit-details-marker{display:none}details.sec>summary h4{display:inline}details.sec>summary::after{content:" ▸ mostra";color:var(--muted);font-size:12px}details.sec[open]>summary::after{content:" ▾ nascondi"}
.card:target,.fact:target,.fact-line:target{outline:2px solid var(--bassa);outline-offset:2px}
@media print{.toolbar{display:none}}`;

export const INTERACTIVE_JS = `(function(){
var G=['sites','companies','scenarios','severity','audience'];
var sel={};G.forEach(function(g){sel[g]=[]});
var bar=document.getElementById('filtri');
function tokensOf(el,g){var v=el.getAttribute('data-'+g);return v===null?null:v.split(' ').filter(Boolean)}
function apply(){
  var cards=0,shown=0;
  document.querySelectorAll('[data-sites],[data-companies],[data-scenarios],[data-severity],[data-audience]').forEach(function(el){
    var ok=G.every(function(g){var s=sel[g];if(!s.length)return true;var t=tokensOf(el,g);if(t===null)return true;return t.some(function(x){return s.indexOf(x)>=0})});
    el.classList.toggle('f-hide',!ok);
    if(el.classList.contains('card')){cards++;if(ok)shown++}
  });
  var n=document.getElementById('filtri-n');if(n)n.textContent=shown+(shown===1?' scheda':' schede')+' su '+cards;
}
function reset(){G.forEach(function(g){sel[g]=[]});if(bar)bar.querySelectorAll('input[type=checkbox]').forEach(function(c){c.checked=false});apply()}
if(bar){
  bar.addEventListener('change',function(e){var c=e.target;if(!c.matches('input[data-group]'))return;var g=c.getAttribute('data-group');var i=sel[g].indexOf(c.value);if(c.checked&&i<0)sel[g].push(c.value);if(!c.checked&&i>=0)sel[g].splice(i,1);apply()});
  var b=document.getElementById('filtri-azzera');if(b)b.addEventListener('click',reset);
}
function num(s){var t=s.replace(/\\s/g,'').replace(/\\./g,'').replace(',','.');return /^-?\\d+(\\.\\d+)?$/.test(t)?parseFloat(t):null}
document.querySelectorAll('table.sortable').forEach(function(t){
  var head=t.rows[0];if(!head||t.querySelector('[colspan]'))return;
  Array.prototype.forEach.call(head.cells,function(th,idx){
    th.tabIndex=0;th.setAttribute('role','columnheader');
    function sort(){
      var asc=th.getAttribute('aria-sort')!=='ascending';
      Array.prototype.forEach.call(head.cells,function(o){o.removeAttribute('aria-sort')});th.setAttribute('aria-sort',asc?'ascending':'descending');
      var body=t.tBodies[0]||t;var rows=Array.prototype.slice.call(t.rows,1);
      rows.sort(function(a,b){var x=(a.cells[idx]||{textContent:''}).textContent.trim(),y=(b.cells[idx]||{textContent:''}).textContent.trim();var nx=num(x),ny=num(y);var r=nx!==null&&ny!==null?nx-ny:x.localeCompare(y,'it',{numeric:true});return asc?r:-r});
      rows.forEach(function(r){body.appendChild(r)});
    }
    th.addEventListener('click',sort);th.addEventListener('keydown',function(e){if(e.key==='Enter'||e.key===' '){e.preventDefault();sort()}});
  });
});
function reveal(){var id=decodeURIComponent(location.hash.slice(1));if(!id)return;var t=document.getElementById(id);if(t&&t.offsetParent===null&&t.tagName!=='A'){reset()}}
window.addEventListener('hashchange',reveal);reveal();
document.addEventListener('click',function(e){var a=e.target.closest&&e.target.closest('a[href^="data:image"]');if(!a)return;e.preventDefault();fetch(a.getAttribute('href')).then(function(r){return r.blob()}).then(function(b){window.open(URL.createObjectURL(b),'_blank')})});
window.addEventListener('beforeprint',function(){document.querySelectorAll('details').forEach(function(d){d.open=true})});
})();`;

const MIME: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };

/** Incorpora nel file le sole immagini mostrate (src="evidenze/…"), così il rapporto non dipende dalla cartella. */
export function inlineImages(html: string, runDir: string): { html: string; inlined: number; missing: string[] } {
  const missing: string[] = [];
  let inlined = 0;
  const out = html.replace(/(src|href)="(evidenze\/[^"]+\.(?:png|jpe?g|gif|webp))"/gi, (whole, attr: string, rel: string) => {
    const file = normalize(join(runDir, rel.replace(/&amp;/g, '&').replace(/&#39;/g, "'")));
    const mime = MIME[extname(file).toLowerCase()];
    if (!mime || !file.startsWith(normalize(runDir)) || !existsSync(file)) {
      missing.push(rel);
      return whole;
    }
    inlined++;
    return `${attr}="data:${mime};base64,${readFileSync(file).toString('base64')}"`;
  });
  return { html: out, inlined, missing };
}

export { token };
