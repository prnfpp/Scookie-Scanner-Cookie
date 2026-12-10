import type { Facet } from './filtri.js';
import { tokens } from './filtri.js';
import type { Audience, CellState, MatrixCell, Quadro } from './quadro.js';

const esc = (v: unknown) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const listIt = (xs: string[]) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} e ${xs[xs.length - 1]}`);

/** Simboli della matrice: leggibili anche in bianco e nero (forma diversa, non solo colore). */
export const SYMBOL: Record<CellState, { sym: string; label: string }> = {
  attivo: { sym: '●', label: 'attivo: scrive identificativi o invia dati' },
  risorse: { sym: '◐', label: 'solo caricamento di risorse (script, immagini), nessun dato inviato' },
  'non-osservato': { sym: '○', label: 'non osservato' },
  'non-verificabile': { sym: '–', label: 'non verificabile: scenario non eseguito o non applicabile' },
};

/** Ripetibilità di una cella in forma breve. */
function repeatsOf(c: MatrixCell): string {
  if (c.state === 'non-verificabile') return '';
  if (c.manual) return 'sessione manuale';
  if (c.manualSeen) return `${c.seen}/${c.of}, solo manuale${c.auto ? `; in automatico ${SYMBOL[c.auto.state].sym} ${c.auto.seen}/${c.auto.of}` : ''}`;
  return c.of && c.of > 1 ? `${c.seen}/${c.of}` : 'sessione automatica';
}

export interface QuadroContext {
  sites: string[];
  repetitions: number;
  validSessions: number;
  /** Screenshot del banner per sito: primo livello e preferenze. */
  banners: {
    site: string;
    session: string;
    first?: { file: string; label: string };
    second?: { file: string; label: string };
    commands?: { accept: string[]; reject: string[]; preferences: string[] };
    /** Il sito non ha banner né gestore del consenso: l'immagine è la pagina all'arrivo. */
    noBanner?: boolean;
    /** Informativa usata come elenco dichiarato per il sito senza banner (di norma quella di un altro sito). */
    policy?: string;
  }[];
  /** Scheda tecnica di ogni azienda della matrice. */
  vendorCard: Map<string, string>;
  /** Scheda a cui porta una cella della mappa (azienda e momento), se c'è. */
  cellCard?: (vendor: string, momentId: string) => string | undefined;
  /** Schede citate nei percorsi di lettura per ruolo. */
  roleLinks: Record<Audience, string[]>;
  /** Dimensioni di filtro di ogni scheda (stesse di dati.json): servono agli attributi data-* dell'HTML interattivo. */
  facets?: Record<string, Facet>;
}

const GLOSSARY: [string, string][] = [
  ['Cookie di prima e di terza parte', 'Un cookie di prima parte è scritto dal sito che si sta visitando; uno di terza parte da un altro dominio incorporato nella pagina (un fornitore di statistica o pubblicità). I cookie di terza parte permettono al fornitore di riconoscere la stessa persona su siti diversi.'],
  ['Identificativo', 'Un codice scritto nel browser (cookie o archivio locale) che distingue un visitatore da un altro. Quando compare prima o contro la scelta dell\'utente è il segno più diretto di un tracciamento.'],
  ['Consenso, rifiuto, revoca', 'Il consenso è la scelta di accettare dal banner; il rifiuto è la scelta contraria; la revoca è il ripensamento successivo. L\'art. 7(3) GDPR prevede che revocare sia facile quanto accordare il consenso.'],
  ['Consent Mode', 'Meccanismo con cui un sito comunica a Google, tramite parametri nelle richieste (gcs, gcd), se l\'uso di archiviazione, misurazione e pubblicità è concesso o negato. Il rapporto riporta lo stato letto nelle richieste.'],
  ['Registrazione delle sessioni (session replay)', 'Strumenti che registrano ciò che il visitatore fa nella pagina (clic, movimenti, testo digitato nei moduli) per riprodurlo in seguito. Possono catturare dati personali inseriti nei campi.'],
  ['Tagging lato server', 'Invece di inviare i dati direttamente al fornitore, il browser li invia a un indirizzo del sito stesso, che li inoltra. Dal browser non si vede chi li riceve alla fine.'],
  ['DPO', 'Responsabile della protezione dei dati: la figura che in azienda vigila sul trattamento dei dati personali.'],
  ['Primo e secondo livello del banner', 'Il primo livello è il banner come appare all\'arrivo sul sito; il secondo è il pannello delle preferenze per categoria che si apre da lì.'],
  ['CMP (gestore del consenso)', 'Il software che mostra il banner, registra la scelta e, di norma, blocca o attiva gli strumenti di conseguenza (es. OneTrust, Cookiebot, iubenda).'],
];

const ROLE_TEXT: Record<Audience, { who: string; where: string }> = {
  DPO: { who: 'Se sei il DPO o il consulente legale', where: 'leggi i fatti principali (con le norme collegate e la solidità della prova), poi le schede indicate: ognuna ha i riferimenti normativi e le prove con impronta; i limiti sono in fondo a questa parte e nelle appendici.' },
  Marketing: { who: 'Se sei del marketing', where: 'parti dalla mappa fornitori × momenti: dice quali strumenti agiscono prima della scelta, dopo il rifiuto o dopo la revoca; poi apri la scheda dell\'azienda interessata.' },
  Sviluppo: { who: 'Se sei dello sviluppo', where: 'vai alle schede tecniche: ognuna ha "Come riprodurlo" passo per passo con gli strumenti del browser, "Da dove nasce" e gli estratti delle richieste; l\'inventario completo è nell\'appendice.' },
};

/** Etichetta breve del sito nelle celle: con più sottodomini dello stesso dominio basta il prefisso (www, app). */
function siteLabels(hosts: string[]): Map<string, string> {
  const suffix = (h: string) => h.split('.').slice(-2).join('.');
  const short = hosts.length > 1 && new Set(hosts.map(suffix)).size === 1 && hosts.every((h) => h.split('.').length > 2) && new Set(hosts.map((h) => h.split('.')[0])).size === hosts.length;
  return new Map(hosts.map((h) => [h, short ? h.split('.')[0] : h]));
}

export function renderQuadroHtml(q: Quadro, c: QuadroContext): string {
  const out: string[] = [];
  const hosts = c.sites;
  const label = siteLabels(hosts);
  const lbl = (h: string) => label.get(h) ?? h;
  const shortened = hosts.some((h) => lbl(h) !== h);

  // A1: cosa abbiamo verificato e come
  out.push(`<a id="qa-1" class="anchor"></a><h3>1. Cosa abbiamo verificato e come</h3>
<p>Abbiamo visitato ${esc(listIt(hosts))} ${c.repetitions > 1 ? `${c.repetitions} volte` : 'una volta'} con un profilo di browser pulito, simulando i comportamenti che un visitatore può avere davanti al banner. Per ciascuno abbiamo registrato i cookie scritti, gli archivi locali e le comunicazioni verso altri domini, confrontandoli con quanto il sito dichiara. Sessioni valide: ${c.validSessions}. Il rapporto descrive fatti e li collega alle norme: non valuta la conformità e non indica correzioni.</p>
<table class="scen"><tr><th>Comportamento simulato</th><th>Cosa si fa</th>${hosts.map((h) => `<th>${esc(h)}</th>`).join('')}</tr>
${q.scenari
  .map(
    (s) =>
      `<tr><td><strong>${esc(s.label)}</strong></td><td>${esc(s.what)}</td>${hosts
        .map((h) => {
          const x = s.sites.find((y) => y.site === h);
          if (!x) return '<td>—</td>';
          return x.state === 'eseguito' ? `<td>✔ eseguito${x.sessions > 1 ? ` (${x.sessions} sessioni)` : ''}${x.note ? `<br><span class="muted">${esc(x.note)}</span>` : ''}</td>` : `<td class="na">✖ ${esc(x.state)}${x.note ? `<br><span class="muted">${esc(x.note)}</span>` : ''}</td>`;
        })
        .join('')}</tr>`,
  )
  .join('')}</table>`);

  // A2: matrice
  const legend = (Object.keys(SYMBOL) as CellState[]).map((k) => `<span class="sym">${SYMBOL[k].sym}</span> ${esc(SYMBOL[k].label)}`).join(' · ') + (q.matrice.rows.some((r) => Object.values(r.cells).some((cs) => cs.some((x) => x.simulated))) ? ' · † revoca simulata via API: comando dato al gestore del consenso, non clic sull\'interfaccia (prova più debole)' : '') + (q.matrice.rows.some((r) => Object.values(r.cells).some((cs) => cs.some((x) => x.manualSeen))) ? ' · «solo manuale»: visto solo nella navigazione manuale, non nelle ripetizioni automatiche' : '');
  out.push(`<a id="qa-2" class="anchor"></a><h3>2. Mappa: chi fa cosa e quando</h3>
<p class="muted">Righe: aziende e strumenti osservati. Colonne: momenti rispetto alla scelta. In ogni cella, per sito, lo stato e le ripetizioni in cui si è osservato (es. 3/3).</p>
${
  q.matrice.rows.length
    ? `<table class="matrix" id="matrice"><tr><th>Azienda e strumenti</th><th>Categoria dichiarata (centro preferenze / cookie policy)</th>${q.matrice.moments.map((m) => `<th>${esc(m.label)}</th>`).join('')}</tr>
${q.matrice.rows
  .map((r) => {
    const card = c.vendorCard.get(r.vendor);
    const rowSites = [...new Set(Object.values(r.cells).flatMap((cs) => cs.map((x) => x.site)))];
    return `<tr data-vendor="${esc(r.vendor)}" data-companies="${esc(tokens([r.vendor]))}" data-sites="${esc(tokens(rowSites))}"><td>${card ? `<a href="#${esc(card)}"><strong>${esc(r.vendor)}</strong></a>` : `<strong>${esc(r.vendor)}</strong>`}${r.tools.length > 1 || r.tools[0] !== r.vendor ? `<br><span class="muted">${esc(r.tools.join(', '))}</span>` : ''}</td><td>${esc(r.declared)}</td>${q.matrice.moments
      .map((m) => `<td>${r.cells[m.id]
        .map((cell) => {
          const inner = `<div class="cell s-${cell.state}" title="${esc(SYMBOL[cell.state].label)}"><span class="sym">${SYMBOL[cell.state].sym}</span> ${esc(lbl(cell.site))}${repeatsOf(cell) ? ` <span class="muted">${esc(repeatsOf(cell))}</span>` : ''}${cell.simulated ? ' <span class="muted" title="revoca simulata via API">†</span>' : ''}</div>`;
          // la cella porta alla scheda di quell'azienda in quel momento (anche nel PDF: il collegamento resta); le celle senza fatto non portano a nulla
          const target = cell.state === 'attivo' || cell.state === 'risorse' ? (c.cellCard ? c.cellCard(r.vendor, m.id) : card) : undefined;
          return target ? `<a class="cell-link" href="#${esc(target)}" title="Apri la scheda ${esc(target)}">${inner}</a>` : inner;
        })
        .join('')}</td>`)
      .join('')}</tr>`;
  })
  .join('')}</table>
<p class="muted legend">${legend}</p>${shortened ? `<p class="muted">${hosts.map((h) => `${esc(lbl(h))} = ${esc(h)}`).join('; ')}.</p>` : ''}${q.matrice.omitted ? `<p class="muted">Altre ${q.matrice.omitted} aziende con sola presenza di risorse o attività in un solo momento sono nell'inventario (appendice).</p>` : ''}`
    : '<p>Nessuno strumento di statistica, pubblicità o registrazione osservato nei momenti verificati.</p>'
}`);

  // A3: dichiarato e osservato
  out.push(`<a id="qa-3" class="anchor"></a><h3>3. Cosa dichiara il sito e cosa fa</h3>`);
  const shownBanners: QuadroContext['banners'] = [];
  for (const b of c.banners) {
    const same = b.commands && shownBanners.find((x) => x.first && JSON.stringify(x.commands) === JSON.stringify(b.commands));
    if (same) {
      // stessi comandi al primo livello di un sito già mostrato: si indica dove sono gli screenshot, senza ripeterli
      out.push(`<div class="banner-fig"><p><strong>${esc(b.site)}</strong> — comandi al primo livello uguali a quelli di ${esc(same.site)}. Screenshot: ${[b.first && `<a href="${esc(b.first.file)}">primo livello</a>`, b.second && `<a href="${esc(b.second.file)}">preferenze</a>`].filter(Boolean).join(', ') || 'non disponibili'}.</p></div>`);
      continue;
    }
    if (b.noBanner) {
      out.push(
        `<div class="banner-fig"><p><strong>${esc(b.site)}</strong> — il sito non ha banner né gestore del consenso: non mostra alcuna scelta al visitatore.${b.policy ? ` L'elenco dichiarato usato per il confronto è quello della cookie policy <code>${esc(b.policy)}</code>.` : ''}</p>${b.first ? `<div class="shots"><figure><img src="${esc(b.first.file)}" alt="pagina all'arrivo"><figcaption>pagina all'arrivo: nessun banner — sessione ${esc(b.session)}</figcaption></figure></div>` : ''}</div>`,
      );
      continue;
    }
    shownBanners.push(b);
    const figs = [b.first && { ...b.first, cap: 'primo livello del banner' }, b.second && { ...b.second, cap: 'secondo livello (preferenze)' }].filter(Boolean) as { file: string; label: string; cap: string }[];
    out.push(`<div class="banner-fig"><p><strong>${esc(b.site)}</strong>${b.commands ? ` — comandi al primo livello: ${b.commands.accept.length ? `accetta (${esc(b.commands.accept.join(', '))})` : 'accetta: nessuno'}; ${b.commands.reject.length ? `rifiuta (${esc(b.commands.reject.join(', '))})` : 'rifiuta: nessuno'}; ${b.commands.preferences.length ? `preferenze (${esc(b.commands.preferences.join(', '))})` : 'preferenze: nessuno'}` : ''}</p>
${figs.length ? `<div class="shots">${figs.map((f) => `<figure><img src="${esc(f.file)}" alt="${esc(f.cap)}"><figcaption>${esc(f.cap)} — sessione ${esc(b.session)}</figcaption></figure>`).join('')}</div>` : '<p class="muted">Nessuno screenshot del banner disponibile per questo sito.</p>'}</div>`);
  }
  out.push(
    q.discrepanze.length
      ? `<p>Elementi osservati in una categoria diversa da quella dichiarata:</p><table><tr><th>Elemento</th><th>Siti</th><th>Dichiarato come…</th><th>Osservato come…</th></tr>${q.discrepanze.map((d) => `<tr><td><code>${esc(d.name)}</code></td><td>${esc(d.site)}</td><td>${esc(d.declared)}</td><td>${esc(d.observed)}</td></tr>`).join('')}</table>${q.discrepanzeAltre ? `<p class="muted">Altri ${q.discrepanzeAltre} elementi con discrepanza sono nell'appendice "Inventario".</p>` : ''}`
      : '<p>Non risultano elementi osservati in una categoria diversa da quella dichiarata, né elementi di tracciamento assenti dall\'elenco dichiarato.</p>',
  );

  // A4: fatti principali
  out.push(`<a id="qa-4" class="anchor"></a><h3>4. I fatti principali</h3>
${q.fatti.length ? '<p class="muted">Raggruppati per causa e ordinati per priorità di verifica, solidità della prova e ripetibilità. La priorità indica l\'ordine in cui conviene esaminarli, non una valutazione di conformità. Le norme collegate a ogni fatto sono indicate per nome, senza qualificarlo: la valutazione giuridica spetta al consulente legale.</p>' : '<p>Nessun fatto con priorità di verifica alta o media.</p>'}
${q.fatti
  .map(
    (f) => {
      const fx = f.findings.map((id) => c.facets?.[id]).filter((x): x is Facet => !!x);
      const u = (xs: string[]) => [...new Set(xs)];
      const extra = fx.length ? ` data-companies="${esc(tokens(u(fx.flatMap((x) => x.companies))))}" data-scenarios="${esc(tokens(u(fx.flatMap((x) => x.scenarios))))}"` : '';
      return `<div class="fact fact-${esc(f.severity)}" id="fatto-${f.n}" data-sites="${esc(tokens(f.sites))}" data-audience="${esc(tokens(f.audience))}" data-severity="${esc(tokens([f.severity]))}"${extra}><h4>${f.n}. ${esc(f.title)} <span class="sev sev-${esc(f.severity)}">${esc(f.severity)}</span></h4>
<dl><dt>Cosa succede</dt><dd>${esc(f.what)}</dd>
<dt>Perché è rilevante</dt><dd>${esc(f.why)}</dd>
<dt>Solidità della prova</dt><dd>${esc(f.solidity)}</dd>
<dt>Chi deve guardarlo</dt><dd>${f.audience.map((a) => `<span class="aud">${esc(a)}</span>`).join(' ')} <span class="muted">· schede tecniche:</span> ${f.findings.map((id) => `<a href="#${esc(id)}">${esc(id)}</a>`).join(', ')}</dd></dl></div>`;
    },
  )
  .join('')}${
  q.altriFatti?.length
    ? `<h4 id="altri-fatti">Altri fatti (${q.altriFatti.length})</h4><p class="muted">Gli altri punti della sintesi, nello stesso ordine, una riga ciascuno; il dettaglio è nelle schede indicate.</p><ul class="other-facts">${q.altriFatti
        .map((f) => {
          const fx = f.findings.map((id) => c.facets?.[id]).filter((x): x is Facet => !!x);
          const u = (xs: string[]) => [...new Set(xs)];
          const extra = fx.length ? ` data-companies="${esc(tokens(u(fx.flatMap((x) => x.companies))))}" data-scenarios="${esc(tokens(u(fx.flatMap((x) => x.scenarios))))}"` : '';
          return `<li class="fact-line fact-${esc(f.severity)}" id="fatto-${f.n}" data-sites="${esc(tokens(f.sites))}" data-audience="${esc(tokens(f.audience))}" data-severity="${esc(tokens([f.severity]))}"${extra}><strong>${f.n}. ${esc(f.title)}</strong> <span class="sev sev-${esc(f.severity)}">${esc(f.severity)}</span> — ${esc(f.what)} <span class="muted">Solidità:</span> ${esc(f.solidity)} <span class="muted">· schede:</span> ${f.findings.map((id) => `<a href="#${esc(id)}">${esc(id)}</a>`).join(', ')}</li>`;
        })
        .join('')}</ul>`
    : ''
}`);

  // A5: percorsi di lettura
  out.push(`<a id="qa-5" class="anchor"></a><h3>5. Percorsi di lettura</h3><div class="roles">${(['DPO', 'Marketing', 'Sviluppo'] as Audience[])
    .map((a) => `<div><strong>${esc(ROLE_TEXT[a].who)}</strong> ${esc(ROLE_TEXT[a].where)}${c.roleLinks[a].length ? ` Schede: ${c.roleLinks[a].map((id) => `<a href="#${esc(id)}">${esc(id)}</a>`).join(', ')}.` : ''}</div>`)
    .join('')}</div>`);

  // A6: limiti in breve
  out.push(`<a id="qa-6" class="anchor"></a><h3>6. Limiti in breve</h3><ul>${q.limiti.map((l) => `<li>${esc(l)}</li>`).join('')}</ul><p class="muted">L'elenco completo dei limiti e di ciò che non è stato osservato è nell'appendice "Limiti e anomalie".</p>`);

  // A7: glossario
  out.push(`<a id="qa-7" class="anchor"></a><h3>7. Glossario</h3><dl class="glossary">${GLOSSARY.map(([t, d]) => `<dt>${esc(t)}</dt><dd>${esc(d)}</dd>`).join('')}</dl>`);
  return out.join('\n');
}

export const QUADRO_CSS = `
.other-facts{padding-left:1.1em}.other-facts li{font-size:10.5px;line-height:1.3;margin:2px 0;break-inside:avoid}
.matrix td,.matrix th{font-size:11px;padding:2px 5px}.matrix td .muted{font-size:10px;line-height:1.25}.matrix .cell{line-height:1.3}.matrix th:nth-child(1){width:21%}.matrix th:nth-child(2){width:15%}.matrix th:nth-child(n+3){width:16%}.matrix{break-inside:avoid}a.cell-link{color:inherit;text-decoration:none}a.cell-link:hover .cell{background:#e8f0fe}.scen td,.scen th{padding:2px 5px;font-size:11.5px}.scen th:nth-child(1){width:19%}.scen th:nth-child(2){width:33%}.roles div{break-inside:avoid}.glossary dt{break-after:avoid}.sym{font-weight:700;display:inline-block;min-width:1em;text-align:center}.s-attivo .sym{color:var(--alta)}.s-risorse .sym{color:var(--media)}.legend{line-height:1.8}
.scen td.na{color:var(--muted)}.fact{border:1px solid var(--line);border-left:5px solid var(--info);border-radius:6px;padding:6px 12px;margin:8px 0;page-break-inside:avoid}.fact-alta{border-left-color:var(--alta)}.fact-media{border-left-color:var(--media)}.fact h4{margin:2px 0 6px;font-size:14.5px}.fact dl{margin:0;display:grid;grid-template-columns:150px 1fr;gap:2px 10px}.fact dt{font-weight:600;color:var(--muted);font-size:12px}.fact dd{margin:0}
.aud{display:inline-block;border:1px solid var(--fg);border-radius:10px;padding:0 8px;font-size:11.5px;font-weight:600}.roles div{border:1px solid var(--line);border-radius:6px;padding:6px 10px;margin:6px 0}.glossary{font-size:13px;line-height:1.4}.glossary dt{font-weight:600;margin-top:4px}.glossary dd{margin:0 0 0 0}.banner-fig .shots figure{width:calc(40% - 4px)}
.sec h4{font-size:13.5px;margin:10px 0 3px}.sec p{margin:3px 0}.sec ol,.sec ul{margin:2px 0}.sec .part{margin-top:6px;padding-top:4px}.sec h5{font-size:12.5px;margin:6px 0 2px}.tabs .tab{border:1px solid var(--line);border-radius:6px;padding:8px 12px;margin:8px 0;page-break-inside:avoid}`;
