import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { chromium, type LaunchOptions } from 'playwright';

/**
 * PDF del rapporto, generato con Chromium dallo stesso HTML di report.html: copertina, indice con i numeri di
 * pagina, intestazione con l'ID della rilevazione, numeri di pagina, salti pagina.
 * Intestazione e numeri di pagina usano le "margin box" del CSS di stampa (Chromium 131 o successivo); la copertina
 * è una pagina con nome senza margini e senza margin box.
 */

export interface PdfMeta {
  /** ID della rilevazione (dai dati, non dal nome della cartella: una copia rigenerata conserva lo stesso ID). */
  id: string;
  cliente: string;
  committente?: string;
  sottotitolo?: string;
  siti: string[];
  /** Date già formattate con il fuso (testo). */
  rilevazione: string;
  rigenerato?: string;
  rivisto?: boolean;
  toolVersion: string;
  toolCommit?: string | null;
  /** Impronta delle prove (vedi calcolo in run.ts) e numero dei file coperti. */
  improntaProve: string;
  fileProve: number;
  browser: string;
}

export interface PdfResult {
  pages: number;
  /** Pagina di ogni voce dell'indice (id dell'ancora → pagina). */
  pageOf: Record<string, number>;
  /** Pagine occupate dalla Parte A (la consegna chiede al massimo 5). */
  partAPages: number | null;
  /** I numeri stampati nell'indice coincidono con le pagine reali del PDF. */
  indexOk: boolean;
  notes: string[];
}

const cssStr = (s: string) => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, ' ');
const escH = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** CSS di stampa del PDF: pagina, intestazione e piè di pagina, copertina, indice, salti pagina. */
export function printCss(meta: Pick<PdfMeta, 'id' | 'cliente'>): string {
  const boxes = (none: boolean) =>
    none
      ? '@top-left{content:none}@top-right{content:none}@bottom-left{content:none}@bottom-right{content:none}@bottom-center{content:none}'
      : `@top-left{content:"Rilevazione ${cssStr(meta.id)}";font:7.5pt -apple-system,Helvetica,Arial,sans-serif;color:#5f6368}
@top-right{content:"${cssStr(meta.cliente)}";font:7.5pt -apple-system,Helvetica,Arial,sans-serif;color:#5f6368}
@bottom-left{content:"Rapporto tecnico di verifica · Scookie";font:7.5pt -apple-system,Helvetica,Arial,sans-serif;color:#5f6368}
@bottom-right{content:"Pagina " counter(page) " di " counter(pages);font:7.5pt -apple-system,Helvetica,Arial,sans-serif;color:#5f6368}`;
  return `@page{size:A4;margin:18mm 12mm 16mm;${boxes(false)}}
@page cover{margin:0;${boxes(true)}}
body.pdf{max-width:none;width:auto;padding:0 2px}
.pdf .screen-only{display:none}
.pdf .cover{page:cover;height:297mm;box-sizing:border-box;padding:34mm 24mm 22mm 30mm;border-left:10mm solid #1d1d1f;break-after:page;display:flex;flex-direction:column}
.pdf .cover .kicker{font-size:12pt;letter-spacing:.14em;text-transform:uppercase;color:#5f6368;margin:0 0 10mm}
.pdf .cover h1{font-size:27pt;line-height:1.2;margin:0 0 6mm}.pdf .cover .subtitle{font-size:14pt;margin:0 0 14mm;font-weight:400;color:#3c4043}
.pdf .cover dl{margin:0;display:grid;grid-template-columns:42mm 1fr;gap:3.2mm 6mm;font-size:10.5pt}.pdf .cover dt{font-weight:600;color:#5f6368}.pdf .cover dd{margin:0;overflow-wrap:anywhere}.pdf .cover code{font-size:8.5pt;word-break:break-all}
.pdf .cover .foot{margin-top:auto;font-size:9pt;color:#5f6368;border-top:1px solid #dadce0;padding-top:4mm}
.pdf .indice{break-after:page}.pdf .indice h2{margin-top:0}
.pdf .indice ol{list-style:none;margin:0;padding:0}.pdf .indice li{margin:0}.pdf .indice a{display:flex;align-items:baseline;gap:6px;text-decoration:none;color:#1d1d1f;padding:1.6px 0}
.pdf .indice .l1 a{font-weight:700;margin-top:7px;font-size:11pt}.pdf .indice .l2 a{padding-left:12px;font-size:9.5pt}.pdf .indice .l3 a{padding-left:24px;font-size:9pt;color:#3c4043}
.pdf .indice .t{flex:0 1 auto}.pdf .indice .dots{flex:1 1 auto;border-bottom:1px dotted #9aa0a6;transform:translateY(-3px);min-width:12px}.pdf .indice .pg{flex:0 0 auto;min-width:3ch;text-align:right;font-variant-numeric:tabular-nums}
.pdf h2#parte-a,.pdf h2#parte-b,.pdf h2[id^="app-"]{break-before:page;margin-top:0}
.pdf h2,.pdf h3,.pdf h4,.pdf h5{break-after:avoid}
.pdf .card{break-inside:auto;margin:0 0 8mm}.pdf .card.fits{break-inside:avoid}.pdf .card.long{break-before:page}
.pdf .sec{break-inside:auto}.pdf .sec.short{break-inside:avoid}
.pdf figure,.pdf tr,.pdf .fact,.pdf .brief,.pdf .part pre{break-inside:avoid}
.pdf p,.pdf li{orphans:3;widows:3}
.pdf .shots figure{break-inside:avoid}`;
}

export function coverHtml(m: PdfMeta): string {
  const row = (k: string, v: string) => (v ? `<dt>${escH(k)}</dt><dd>${v}</dd>` : '');
  return `<section class="cover">
<p class="kicker">Rapporto tecnico di verifica</p>
<h1>Uso di cookie e altri strumenti di tracciamento</h1>
${m.sottotitolo ? `<p class="subtitle">${escH(m.sottotitolo)}</p>` : '<p class="subtitle"></p>'}
<dl>
${row('Titolare dei siti', escH(m.cliente))}${row('Committente', m.committente ? escH(m.committente) : '')}${row('Siti verificati', escH(m.siti.join(', ')))}${row('Rilevazione', escH(m.rilevazione))}${row('ID della rilevazione', `<code>${escH(m.id)}</code>`)}${row('Strumento', `Scookie ${escH(m.toolVersion)}${m.toolCommit ? ` · codice <code>${escH(m.toolCommit.slice(0, 12))}</code>` : ''}`)}${row('Browser', escH(m.browser))}${m.rigenerato ? row('Rigenerato', `${escH(m.rigenerato)}, dai dati raccolti nella rilevazione`) : ''}${m.rivisto ? row('Stato', 'rapporto rivisto (revisione manuale applicata)') : ''}
${row('Impronta delle prove (SHA-256)', `<code>${escH(m.improntaProve)}</code><br>calcolata sui ${m.fileProve} file della rilevazione diversi dai rapporti (dati, CSV, prove): vedi appendice «Integrità e allegati»`)}
${row('Impronta di manifest.json', 'nel file <code>manifest.json.sha256</code>, accanto a questo PDF. Non può essere stampata qui: il manifest elenca anche l\'impronta di questo PDF.')}
</dl>
<p class="foot">Il documento ha natura esclusivamente tecnica e descrittiva: riporta fatti osservati e i riferimenti normativi collegati; non contiene valutazioni di conformità né indicazioni correttive.</p>
</section>`;
}

/** Legge dal PDF le destinazioni nominate (id degli elementi) e la pagina di ciascuna. Chromium scrive oggetti in chiaro, senza flussi di oggetti. */
export function pdfDestinations(buf: Buffer): { pages: number; dests: Map<string, number> } {
  const s = buf.toString('latin1');
  const start = new Map<number, number>();
  for (const m of s.matchAll(/(?:^|\n)(\d+) 0 obj\n/g)) start.set(Number(m[1]), m.index! + m[0].length);
  const body = (n: number) => {
    const a = start.get(n);
    if (a === undefined) return '';
    const b = s.indexOf('endobj', a);
    return s.slice(a, b < 0 ? undefined : b);
  };
  const catalog = /\/Type \/Catalog[\s\S]*?>>/.exec(s)?.[0] ?? '';
  const rootId = Number(/\/Pages (\d+) 0 R/.exec(catalog)?.[1] ?? 0);
  const order: number[] = [];
  const walk = (id: number) => {
    const o = body(id);
    if (/\/Type \/Pages/.test(o)) for (const k of /\/Kids \[([^\]]*)\]/.exec(o)?.[1].matchAll(/(\d+) 0 R/g) ?? []) walk(Number(k[1]));
    else order.push(id);
  };
  if (rootId) walk(rootId);
  const index = new Map(order.map((id, i) => [id, i + 1]));
  const dests = new Map<string, number>();
  const destId = Number(/\/Dests (\d+) 0 R/.exec(catalog)?.[1] ?? 0);
  for (const m of body(destId).matchAll(/\/([^\s/[\]<>()]+) \[(\d+) 0 R/g)) {
    const name = m[1].replace(/#([0-9A-Fa-f]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)));
    const page = index.get(Number(m[2]));
    if (page) dests.set(name, page);
  }
  return { pages: order.length, dests };
}

/**
 * Genera il PDF di `htmlPath`. Due passate: la prima con i numeri di pagina segnaposto (stessa larghezza), la
 * seconda con le pagine lette dal PDF; si controlla che la seconda coincida con la prima.
 */
export async function renderPdf(o: { htmlPath: string; pdfPath: string; meta: PdfMeta; launch?: LaunchOptions; log?: (m: string) => void }): Promise<PdfResult> {
  const log = o.log ?? (() => {});
  const notes: string[] = [];
  let browser;
  try {
    browser = await chromium.launch({ headless: true });
  } catch (e) {
    // Chromium incluso non installato: si usa il browser indicato nella configurazione
    if (!o.launch) throw e;
    browser = await chromium.launch(o.launch);
  }
  try {
    const major = Number(browser.version().split('.')[0]);
    if (major < 131) notes.push(`Browser ${browser.version()}: intestazione e numeri di pagina richiedono Chromium 131 o successivo e potrebbero mancare nel PDF.`);
    // larghezza dell'area di stampa (A4 meno i margini laterali) per misurare le schede come saranno impaginate
    const page = await browser.newPage({ viewport: { width: 703, height: 1000 } });
    await page.emulateMedia({ media: 'print' });
    await page.goto(pathToFileURL(o.htmlPath).toString(), { waitUntil: 'load' });
    await page.addStyleTag({ content: printCss(o.meta) });
    const cover = coverHtml(o.meta);
    await page.evaluate((coverHtmlText: string) => {
      document.body.classList.add('pdf');
      const textOf = (el: Element) => {
        const c = el.cloneNode(true) as Element;
        c.querySelectorAll('.up').forEach((x) => x.remove());
        return (c.textContent ?? '').replace(/\s+/g, ' ').trim();
      };
      // voci dell'indice: parti e appendici, schede (Parte B), sezioni della Parte A
      const items: { id: string; title: string; level: number }[] = [];
      // l'ancora vuota prima del titolo non regge un salto pagina (resterebbe in fondo alla pagina precedente): l'id passa al titolo
      document.querySelectorAll('a.anchor[id]').forEach((a) => {
        const h = a.nextElementSibling;
        if (h && (h.tagName === 'H2' || h.tagName === 'H3') && !h.id) {
          h.id = a.id;
          a.removeAttribute('id');
        }
      });
      document.querySelectorAll('h2[id]').forEach((h) => items.push({ id: h.id, title: textOf(h), level: 1 }));
      document.querySelectorAll('h3[id^="qa-"]').forEach((h) => items.push({ id: h.id, title: textOf(h), level: 3 }));
      document.querySelectorAll('.card[id]').forEach((c) => {
        const h = c.querySelector('h3');
        if (h) items.push({ id: c.id, title: textOf(h), level: 2 });
      });
      // ordine del documento
      const pos = (id: string) => document.getElementById(id)!;
      items.sort((x, y) => (pos(x.id).compareDocumentPosition(pos(y.id)) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
      const li = items.map((it) => `<li class="l${it.level}"><a href="#${it.id}"><span class="t">${it.title.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</span><span class="dots"></span><span class="pg" data-id="${it.id}">000</span></a></li>`).join('');
      const idx = document.createElement('section');
      idx.className = 'indice';
      idx.innerHTML = `<h2>Indice</h2><ol>${li}</ol>`;
      document.body.insertAdjacentHTML('afterbegin', coverHtmlText);
      document.body.querySelector('.cover')!.after(idx);
      // salti pagina: una scheda che sta in una pagina non si spezza; una più lunga comincia su una pagina nuova
      const pageH = 263 * 3.7795; // altezza utile in px (A4 meno margini alto 18 e basso 16 mm)
      document.querySelectorAll('.card').forEach((c) => {
        const h = c.getBoundingClientRect().height;
        c.classList.add(h <= pageH * 0.96 ? 'fits' : 'long');
      });
      document.querySelectorAll('.card .sec').forEach((s) => {
        if (s.getBoundingClientRect().height <= pageH * 0.45) s.classList.add('short');
      });
    }, cover);

    const setNumbers = (pageOf: Record<string, number> | null) =>
      page.evaluate((m) => {
        document.querySelectorAll<HTMLElement>('.indice .pg').forEach((el) => {
          el.textContent = m ? String(m[el.dataset.id!] ?? '') : '000';
        });
      }, pageOf);
    const print = () => page.pdf({ preferCSSPageSize: true, printBackground: true, outline: true, tagged: true });

    await setNumbers(null);
    let buf = await print();
    let info = pdfDestinations(buf);
    let pageOf: Record<string, number> = {};
    let ok = false;
    for (let pass = 0; pass < 3 && !ok; pass++) {
      pageOf = Object.fromEntries([...info.dests].filter(([k]) => k !== ''));
      await setNumbers(pageOf);
      buf = await print();
      info = pdfDestinations(buf);
      ok = Object.entries(pageOf).every(([id, p]) => info.dests.get(id) === p);
    }
    if (!ok) notes.push("L'indice del PDF potrebbe non coincidere con le pagine (la numerazione non si è stabilizzata dopo tre passate).");
    const ids = await page.evaluate(() => Array.from(document.querySelectorAll<HTMLElement>('.indice .pg')).map((e) => e.dataset.id!));
    const missing = ids.filter((id) => !info.dests.has(id));
    if (missing.length) {
      ok = false;
      notes.push(`Voci dell'indice senza pagina nel PDF: ${missing.slice(0, 5).join(', ')}.`);
    }
    writeFileSync(o.pdfPath, buf);
    const a = info.dests.get('parte-a');
    const b = info.dests.get('parte-b');
    const result: PdfResult = { pages: info.pages, pageOf: Object.fromEntries([...info.dests].filter(([k]) => ids.includes(k))), partAPages: a && b ? b - a : null, indexOk: ok, notes };
    if (result.partAPages !== null && result.partAPages > 5) notes.push(`La Parte A occupa ${result.partAPages} pagine stampate (l'obiettivo è 5 al massimo).`);
    for (const n of notes) log(`PDF: ${n}`);
    return result;
  } finally {
    await browser.close();
  }
}
