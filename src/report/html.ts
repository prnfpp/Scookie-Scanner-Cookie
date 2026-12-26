import type { ExitInfo } from '../browser/exit.js';
import type { AuditConfig } from '../config/schema.js';
import type { DiscoveryResult } from '../discovery/discover.js';
import { CATEGORY_LABEL, EVIDENCE_LABEL, groupBy, noBannerSites, observedScenario, requestEvidenceLevel, RULE_MOMENT } from '../rules/helpers.js';
import type { ComparisonRow, DeclaredSet, Finding, SessionResult, Severity } from '../types.js';
import { manualIncomplete, NON_TECHNICAL } from '../types.js';
import { identitaDiProva } from '../util/identita-prova.js';
import { firstLayerOf } from './banner-layer.js';
import { repeatsShort, repeatsText } from './repeats.js';
import { pageviewCoherence } from './coherence.js';
import { COOKIE_STATE_LABEL, isMatomo, matomoCookieMode } from '../classify/firstparty.js';
import { CLAIM_LABEL, compareTextual } from '../declared/textual.js';
import { companyKey } from './summary.js';
import { momentLabel } from './consolidate.js';
import { categoriesUnreliable, NO_STATS_CATEGORY } from '../rules/regole/struttura-banner.js';
import type { TestEntry } from '../util/pii.js';
import { nWords, plural } from '../util/text.js';
import { buildQuadro, type Quadro } from './quadro.js';
import { PRIORITY_NOTE, QUADRO_CSS, renderAnswersHtml, renderQuadroHtml, type QuadroContext } from './quadro-html.js';
import { origin, ORIGIN_NO_REQUESTS, ORIGIN_UNAVAILABLE, placeOf, reproduction, scenarioToReproduce, trunc, type SchedaCtx } from './schede.js';
import type { Audience } from './quadro.js';
import type { ControlliResult } from './controlli.js';
import { isAutoNote } from './triage.js';
import { ADAPTERS } from '../cmp/registry.js';
import { FINGERPRINT_RULE } from './impronta.js';
import { cellCards, facetsOf, knownCompanies, token, tokens, type Facet } from './filtri.js';
import { INTERACTIVE_CSS, INTERACTIVE_JS, toolbarHtml, type FacetGroup } from './interattivo.js';

export interface ReportInput {
  config: AuditConfig;
  /** Nome del file di configurazione usato (distinto dal nome del cliente) e sua impronta. */
  configFile?: string;
  configSha256?: string;
  /** Versione esatta del codice dello strumento (commit), se disponibile. */
  toolCommit?: string | null;
  /** Rapporto rigenerato dai dati già raccolti (data della rigenerazione). */
  regeneratedAt?: string;
  toolVersion: string;
  browserVersion: string;
  userAgent: string;
  /** User agent della finestra delle navigazioni manuali, se diverso. */
  userAgentManual?: string;
  startedAt: string;
  endedAt: string;
  discovery: DiscoveryResult[];
  sessions: SessionResult[];
  declared: DeclaredSet[];
  comparison: ComparisonRow[];
  findings: Finding[];
  /** Sessioni divise tra siti (pagine su altri host) ed elenchi dichiarati scartati: vanno tra le anomalie. */
  attributionNotes?: string[];
  /** Dati digitati dall'operatore nelle navigazioni manuali, riconosciuti come dati di prova. */
  typedData?: TestEntry[];
  /** Per le navigazioni manuali valeva l'identità fittizia predefinita dello strumento (nessun dato dichiarato). */
  defaultIdentity?: boolean;
  files: { path: string; sha256: string; bytes: number }[];
  normsPath: string;
  exit: ExitInfo;
  /** Revisione manuale (revisione.csv compilato): esito e nota per scheda, per chiave stabile. */
  review?: Map<string, ReviewEntry>;
  /** Parte A già calcolata (la stessa che sta in dati.json); se manca, si calcola dai rilievi del rapporto. */
  quadro?: Quadro;
  /** Dimensioni di filtro per scheda (le stesse di dati.json); se mancano si calcolano dai rilievi. */
  filtri?: Record<string, Facet>;
  /** Versione interattiva: barra dei filtri, prove ripiegate, script incorporato (nessuna risorsa esterna). */
  interactive?: boolean;
  /** ID della rilevazione (dai dati) e impronta delle prove, calcolata prima dei rapporti. */
  idRilevazione?: string;
  improntaProve?: { sha256: string; files: number };
  /** Esito dei controlli di coerenza (appendice 3; gli errori anche in cima al rapporto). */
  controlli?: ControlliResult;
}

export type ReviewOutcome = 'confermato' | 'falso positivo' | 'da verificare' | '';
export interface ReviewEntry {
  esito: ReviewOutcome;
  nota: string;
}

/** Chiave stabile di una scheda (anche per esecuzioni precedenti all'introduzione di "key"). */
export const findingKey = (f: Finding) => f.key ?? `${f.ruleId}|${f.site}|${f.scenario ?? ''}|${f.headline ?? f.description.slice(0, 160)}`;

export const esc = (v: unknown) =>
  String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

const SEV: Severity[] = ['alta', 'media', 'bassa', 'informativa'];
export const sevBadge = (s: Severity) => `<span class="sev sev-${s}" title="${esc(PRIORITY_NOTE)}">${esc(s)}</span>`;
const SCENARIO_TEXT: Record<string, string> = {
  'nessuna-azione': 'prima di qualsiasi scelta',
  accetta: "dopo l'accettazione",
  rifiuta: 'dopo il rifiuto',
  personalizza: 'dopo una scelta per categoria',
  revoca: 'dopo la revoca del consenso',
  chiudi: 'dopo la chiusura del banner con la X',
};
const listIt = (xs: string[]) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} e ${xs[xs.length - 1]}`);
/** Ora locale (Europe/Rome) con il fuso esplicito, es. "07/12/2026, 13:01:07 CET": gli estratti JSON sono in UTC. */
export const fmt = (iso: string) => new Date(iso).toLocaleString('it-IT', { timeZone: 'Europe/Rome', timeZoneName: 'short' });

const LIMITS = [
  'Campione: sono state visitate solo le pagine e i percorsi elencati nell\'appendice «Metodo e perimetro». Comportamenti presenti in altre pagine non sono coperti.',
  'Aree riservate: le pagine che richiedono un accesso (area clienti, account) non sono state visitate, salvo dove indicato.',
  'Variabilità: ogni sessione parte da un profilo browser pulito. Il risultato può variare con test A/B, aste pubblicitarie, geolocalizzazione, configurazioni del gestore del consenso diverse per paese e modifiche del sito nel tempo; la ripetibilità indicata in ogni rilievo misura questa variabilità nelle esecuzioni fatte.',
  'Assenza di rilievi: un rilievo trovato ha le sue prove, ma l\'assenza di rilievi non esclude tracciamenti attivati più tardi del tempo di osservazione indicato nel protocollo (timer, script caricati con ritardo), solo da interazioni non simulate (clic su contenuti, digitazione, video) o diversi per i browser automatizzati, che alcuni siti riconoscono e trattano diversamente da un visitatore. Le sessioni automatiche si dichiarano come browser automatizzato (appendice «Metodo e perimetro», riga "User agent"): i tracciamenti riportati sono stati osservati nonostante questo, mentre tracciamenti attivati solo per i visitatori comuni non sono esclusi.',
  'Tracciamento lato server: se il sito invia dati a un proprio endpoint (es. /g/collect su un sottodominio proprio), i destinatari finali non sono visibili dal browser.',
  'Classificazione: cookie e domini sono classificati con Open Cookie Database e un elenco di domini curato; gli elementi "non classificati" sono elencati e vanno valutati caso per caso.',
  'Paese di uscita: rilevato una volta all\'avvio tramite un servizio esterno; la geolocalizzazione per IP può essere imprecisa.',
  'Natura del documento: lo strumento documenta fatti tecnici e li collega a riferimenti normativi; la valutazione di conformità e la qualificazione giuridica sono a cura del DPO.',
];

export const CSS = `
:root{--fg:#1d1d1f;--muted:#5f6368;--line:#dadce0;--bg:#fff;--alt:#f6f7f9;--alta:#b3261e;--media:#b26a00;--bassa:#1a73e8;--info:#5f6368}
*{box-sizing:border-box}html{-webkit-print-color-adjust:exact;print-color-adjust:exact}body{font:14px/1.5 -apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:var(--fg);background:var(--bg);margin:0;padding:24px;max-width:1100px;margin:auto}
h1{font-size:24px;margin:0 0 4px}.subtitle{font-size:17px;margin:0 0 6px;font-weight:600}h2{font-size:20px;border-bottom:2px solid var(--fg);padding-bottom:4px;margin-top:40px;page-break-after:avoid}h3{font-size:16px;margin:18px 0 6px}
.muted{color:var(--muted)}.warn{border:1px solid var(--media);background:#fff4e5;padding:8px 12px;border-radius:6px}table{border-collapse:collapse;width:100%;margin:8px 0 16px;font-size:12.5px}th,td{border:1px solid var(--line);padding:4px 6px;text-align:left;vertical-align:top;word-break:break-word}th{background:var(--alt)}
.sev{display:inline-block;padding:1px 8px;border-radius:10px;color:#fff;font-size:12px;font-weight:600;text-transform:uppercase}.sev-alta{background:var(--alta)}.sev-media{background:var(--media)}.sev-bassa{background:var(--bassa)}.sev-informativa{background:var(--info)}
.card{border:1px solid var(--line);border-left:5px solid var(--info);border-radius:6px;padding:12px 16px;margin:14px 0;page-break-inside:avoid}.card.alta{border-left-color:var(--alta)}.card.media{border-left-color:var(--media)}.card.bassa{border-left-color:var(--bassa)}
.card h3{margin-top:0}.part{border-top:1px solid var(--line);margin-top:12px;padding-top:8px}.part h4{font-size:14.5px;margin:4px 0 6px}.shots{display:flex;gap:8px;flex-wrap:wrap}.shots figure{margin:0;width:calc(50% - 4px)}.shots img{width:100%;border:1px solid var(--line)}figcaption{font-size:11px;color:var(--muted)}
li,p,dd{overflow-wrap:anywhere}pre{background:var(--alt);padding:8px;font-size:11.5px;white-space:pre-wrap;word-break:break-all;border-radius:4px}code{font-size:12px}
ul{margin:4px 0;padding-left:20px}.kv td:first-child{width:28%;font-weight:600;background:var(--alt)}
.brief{border:1px solid var(--line);border-radius:10px;padding:16px 18px;margin:18px 0;background:var(--alt);page-break-inside:avoid}.brief h2{border:0;margin:0 0 10px;padding:0;font-size:18px}.kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:8px;margin:0 0 12px}.kpi{background:var(--bg);border:1px solid var(--line);border-radius:8px;padding:8px 10px}.kpi b{display:block;font-size:22px;line-height:1.2;font-variant-numeric:tabular-nums}.kpi span{font-size:11.5px;color:var(--muted);text-transform:uppercase;letter-spacing:.04em}.kpi.alta b{color:var(--alta)}.kpi.media b{color:var(--media)}.kpi.bassa b{color:var(--bassa)}.toc{columns:2;column-gap:24px;margin:6px 0 0;padding-left:20px}.toc a{color:var(--fg)}.brief .start li{margin:3px 0}.anchor{display:block;position:relative;top:-8px}.up{float:right;font-size:12px;font-weight:400;color:var(--muted);text-decoration:none}.up:hover{text-decoration:underline}@page{size:A4;margin:14mm 12mm}${QUADRO_CSS}@media print{body{padding:0 2px;max-width:none;width:auto}a{color:inherit}table{table-layout:fixed}.up{display:none}.toc{columns:1}}`;

/**
 * Righe della tabella delle interazioni: le sessioni consecutive "nessuna azione" dello stesso sito con lo stesso esito
 * (una per pagina del campione) diventano una riga sola; l'elenco completo resta in sessioni.csv.
 */
/** Una riga per sito e scenario (sessioni manuali a parte): il dettaglio di ogni sessione è in sessioni.csv. */
function sessionRows(sessions: SessionResult[]) {
  const groups = new Map<string, SessionResult[]>();
  for (const s of sessions) {
    const k = `${s.site}|${s.scenario}|${s.manual ? 'manuale' : ''}`;
    groups.set(k, [...(groups.get(k) ?? []), s]);
  }
  /** Valori distinti con il conteggio, il più frequente per primo: "eseguito (3)". */
  const tally = (xs: string[]) => {
    const m = new Map<string, number>();
    for (const x of xs) m.set(x, (m.get(x) ?? 0) + 1);
    return [...m].sort((a, b) => b[1] - a[1]).map(([v, n]) => (m.size > 1 || xs.length > 1 ? `${v} (${n})` : v));
  };
  return [...groups.values()].map((list) => ({
    s: list[0],
    n: list.length,
    pages: [...new Set(list.map((x) => x.pages.length))].join('/'),
    cmps: tally(list.map((x) => x.interaction.detectedCmps.join(', ') || 'nessun CMP')),
    banner: tally(list.map((x) => (x.interaction.bannerVisibleBefore ? 'visibile' : 'non rilevato'))),
    method: tally(list.map((x) => x.interaction.method)),
    outcome: tally(list.map((x) => x.interaction.outcome)),
    verification: tally(list.map((x) => x.interaction.verification)),
  }));
}

/** Parte A del rapporto: quella già calcolata (la stessa di dati.json), oppure ricalcolata dai rilievi rimasti dopo la revisione. */
export function quadroOf(r: ReportInput, findings: Finding[]): Quadro {
  return (!r.review && r.quadro) || buildQuadro({ sessions: r.sessions, findings, comparison: r.comparison, repetitions: r.config.scenari.ripetizioni, scenarios: r.config.scenari.attivi });
}

/**
 * Testo per il cliente: i nomi interni dei metodi di scelta (`adattatore:onetrust`, `euristica`) diventano descrizioni,
 * anche quando arrivano dentro le descrizioni dei rilievi o dalle rilevazioni passate. I dati grezzi restano invariati.
 */
/**
 * Parte di una nota di revisione destinata al rapporto: il testo dopo «Nel rapporto:». Per il motivo di un'esclusione
 * (`motive`) vale tutta la nota, perché un rilievo tolto va sempre spiegato; le note automatiche non sono mai testo.
 */
export function publicNote(nota: string | undefined, motive = false): string {
  const n = (nota ?? '').trim();
  if (!n || isAutoNote(n)) return '';
  const m = /(?:^|\s)nel rapporto:\s*(.+)$/is.exec(n);
  return m ? m[1].trim() : motive ? n : '';
}

export function clientText(html: string): string {
  const name = (id: string) => ADAPTERS.find((a) => a.id === id)?.name ?? id;
  return html
    .replace(/adattatore:([a-z0-9-]+) \(API\)/g, (_, id: string) => `API di ${name(id)}`)
    .replace(/adattatore:([a-z0-9-]+)/g, (_, id: string) => `comandi del banner ${name(id)}`)
    .replace(/\beuristica: /g, 'riconoscimento dei testi: ')
    .replace(/elenco curato Scookie/g, 'elenco di domini curato');
}

export function renderHtml(r: ReportInput): string {
  const { config, sessions } = r;
  const declaredTest = config.datiDiProva?.length ? config.datiDiProva : r.defaultIdentity ? identitaDiProva() : [];
  // Con la revisione manuale, i rilievi segnati come falso positivo escono dal corpo del rapporto e vanno in coda
  const reviewOf = (f: Finding) => r.review?.get(findingKey(f));
  const findings = r.findings.filter((f) => reviewOf(f)?.esito !== 'falso positivo');
  const excluded = r.findings.filter((f) => reviewOf(f)?.esito === 'falso positivo');
  // nel rapporto rivisto, schede senza esito o "da verificare": non guardate da una persona, segnate «non verificato»
  const unverified = new Set(r.review ? findings.filter((f) => !reviewOf(f)?.esito || reviewOf(f)?.esito === 'da verificare').map((f) => f.id) : []);
  const sites = [...new Set(sessions.map((s) => s.site))];
  const host = (s: string) => {
    try {
      return new URL(s).hostname;
    } catch {
      return s;
    }
  };
  const reps = config.scenari.ripetizioni;
  const withForms = sessions.some((s) => s.manual || s.replay);
  const head: string[] = [];
  const partA: string[] = [];
  const partB: string[] = [];
  const appInv: string[] = [];
  const appMethod: string[] = [];
  const appLim: string[] = [];
  const appAll: string[] = [];

  // Parte A: il quadro, calcolato una volta (stessi dati in dati.json)
  const blockedSites = [...new Set(sessions.filter((s) => s.blocked).map((s) => host(s.site)))];
  const unreachable = sessions.filter((s) => s.unreachable);
  const unreachableSites = [...new Set(unreachable.map((s) => host(s.site)))];
  const allUnreachable = unreachableSites.filter((h) => sessions.filter((s) => host(s.site) === h).every((s) => s.unreachable || s.blocked));
  const bySite = new Map<string, Finding[]>();
  for (const f of findings) for (const s of f.sites?.length ? f.sites : [f.site]) bySite.set(s, [...(bySite.get(s) ?? []), f]);
  const byRule = groupBy(findings, (f) => f.ruleTitle);
  const quadro = quadroOf(r, findings);
  const hashes = new Map(r.files.map((f) => [f.path, f.sha256]));
  // dimensioni di filtro per scheda: una sola funzione (filtri.ts) per dati.json, attributi data-* e barra dei filtri
  const known = knownCompanies(sessions);
  const facets: Record<string, Facet> = Object.fromEntries(findings.map((f) => [f.id, (!r.review && r.filtri?.[f.id]) || facetsOf(f, known)]));
  const ctx: SchedaCtx = { config, sessions, hashes, browserVersion: r.browserVersion, exitCountry: r.exit.verified ? (r.exit.country ?? undefined) : undefined };
  // scheda di ciascuna azienda della matrice e schede citate nei percorsi per ruolo
  const vendorCard = new Map<string, string>();
  for (const f of [...findings.filter((x) => x.parts?.length), ...findings]) if (f.subjects?.[0] && !vendorCard.has(companyKey(f.subjects[0]))) vendorCard.set(companyKey(f.subjects[0]), f.id);
  const cellCard = cellCards(findings, known);
  const roleLinks = Object.fromEntries((['DPO', 'Marketing', 'Sviluppo'] as Audience[]).map((a) => [a, [...new Set(quadro.fatti.filter((x) => x.audience.includes(a)).flatMap((x) => x.findings))]])) as Record<Audience, string[]>;
  const bannerless = noBannerSites(sessions.filter((x) => !x.blocked && !x.unreachable));
  const banners: QuadroContext['banners'] = sites.map((site) => {
    const ss = sessions.filter((x) => x.site === site && !x.blocked && !x.unreachable);
    const policy = r.declared.find((d) => d.site === site && d.policy?.url)?.policy?.url ?? undefined;
    const shot = (label: string) => ss.flatMap((x) => x.screenshots.filter((e) => e.label === label).map((e) => ({ file: e.file, label: e.label, session: x.id })))[0];
    const first = shot('1-banner');
    const second = shot('4-preferenze');
    const ba = ss.find((x) => x.bannerAnalysis)?.bannerAnalysis;
    const fl = ba ? firstLayerOf(ba, ss, site) : undefined;
    return {
      site: host(site),
      session: (first ?? second)?.session ?? '',
      first,
      second,
      commands: fl ? { accept: fl.accept, reject: fl.reject, preferences: fl.preferences } : undefined,
      ...(bannerless.has(site) ? { noBanner: true, ...(policy ? { policy } : {}) } : {}),
    };
  });
  // In breve: i numeri e l'indice cliccabile; il resto del colpo d'occhio è la Parte A
  const sevCount = (sv: Severity) => findings.filter((f) => f.severity === sv).length;
  const validSessions = sessions.filter((s) => !s.blocked && !s.unreachable).length;
  const SEV_KPI: Record<Severity, string> = { alta: 'priorità alta', media: 'priorità media', bassa: 'priorità bassa', informativa: 'di contesto' };
  const fromRule = (f: Finding) => (f.parts?.length ? f.parts : [f]).filter((p) => p.ruleId === 'dati-personali-a-terzi');
  const personalData = new Map<string, { id: string; afterAccept: boolean }[]>();
  for (const f of findings)
    for (const p of fromRule(f))
      for (const h of new Set((p.sites?.length ? p.sites : [p.site]).map(host))) {
        const xs = personalData.get(h) ?? [];
        const old = xs.find((x) => x.id === f.id);
        const afterAccept = (p.key ?? '').includes('|dopo-accettazione');
        if (old) old.afterAccept &&= afterAccept;
        else xs.push({ id: f.id, afterAccept });
        personalData.set(h, xs);
      }
  const answersHtml = renderAnswersHtml(quadro, {
    sites: sites.map(host),
    cellCard,
    vendorCard,
    personalData,
    formsTested: new Set(sessions.filter((s) => (s.manual || s.replay) && !s.blocked && !s.unreachable).map((s) => host(s.site))),
    reviewed: !!r.review,
    unverified: unverified.size,
  });
  const briefHtml = `<div class="brief"><h2>In breve</h2>
<div class="kpis"><div class="kpi"><b>${findings.length}</b><span>rilievi</span></div>${SEV.map((sv) => `<div class="kpi ${sv}"><b>${sevCount(sv)}</b><span>${SEV_KPI[sv]}</span></div>`).join('')}<div class="kpi"><b>${sites.length}</b><span>${sites.length === 1 ? 'sito analizzato' : 'siti analizzati'}</span></div><div class="kpi"><b>${validSessions}</b><span>sessioni valide</span></div></div>
<p class="muted">${PRIORITY_NOTE}: la priorità indica l'ordine in cui conviene esaminare i rilievi, non una valutazione di conformità.${!findings.length && validSessions ? ' Le regole attive non hanno segnalato rilievi sui siti e negli scenari analizzati (limiti nell\'appendice 3).' : ''}</p>
${answersHtml}
<p class="screen-only"><strong>Contenuto</strong></p>
<ol class="toc screen-only"><li><a href="#parte-a">Parte A — Il quadro</a></li><li><a href="#parte-b">Parte B — Schede tecniche</a></li><li><a href="#app-inventario">Appendice 1 — Inventario e confronto con l'elenco dichiarato</a></li><li><a href="#app-metodo">Appendice 2 — Metodo e perimetro</a></li><li><a href="#app-limiti">Appendice 3 — Limiti e anomalie</a></li><li><a href="#app-allegati">Appendice 4 — Integrità e allegati</a></li></ol></div>`;

  head.push(`<!doctype html><html lang="it"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Rapporto tecnico di verifica – ${esc(config.cliente)}</title><style>${CSS}${r.interactive ? INTERACTIVE_CSS : ''}</style></head><body>
<h1>Rapporto tecnico di verifica sull'uso di cookie e altri strumenti di tracciamento</h1>
${config.report.sottotitolo ? `<p class="subtitle">${esc(config.report.sottotitolo)}</p>` : ''}
<p class="muted">${config.committente ? `Committente: ${esc(config.committente)} · ` : ''}Titolare dei siti verificati: ${esc(config.cliente)} · rilevazione del ${esc(fmt(r.startedAt))} · siti: ${esc(sites.map(host).join(', '))} · strumento Scookie ${esc(r.toolVersion)}</p>
${r.regeneratedAt ? `<p class="muted"><strong>Rapporto rigenerato</strong> il ${esc(fmt(r.regeneratedAt))} con Scookie ${esc(r.toolVersion)}, dai dati raccolti nella rilevazione del ${esc(fmt(r.startedAt))}: le sessioni, le prove e i file di traffico sono quelli originali.</p>` : ''}
${r.review ? '' : `<p class="warn"><strong>Rapporto non rivisto.</strong> I rilievi sono come li ha rilevati lo strumento: nessuno è stato verificato da una persona.</p>`}
${!validSessions ? `<p class="warn"><strong>Nessun dato raccolto.</strong> Il sito non è stato caricato in nessuna sessione (${blockedSites.length ? 'accesso bloccato o ' : ''}pagina d'errore o non raggiungibile): questo rapporto non descrive il sito e l'assenza di rilievi non è un esito.</p>` : ''}
${r.controlli?.errori.length ? `<p class="warn"><strong>Controlli di coerenza.</strong> ${nWords(r.controlli.errori.length, 'verifica non è riuscita', 'verifiche non sono riuscite')} alla generazione di questo rapporto: ${r.controlli.errori.slice(0, 3).map((e) => esc(e.messaggio)).join(' · ')}${r.controlli.errori.length > 3 ? ` · e altre ${r.controlli.errori.length - 3}` : ''}. Elenco completo nell'appendice 3: i numeri e i rimandi indicati vanno riletti con i dati (<code>dati.json</code>).</p>` : ''}
${!r.exit.matches ? `<p class="warn"><strong>Paese di uscita.</strong> ${esc(r.exit.note)}</p>` : ''}
${briefHtml}
<h2>Natura del documento</h2>
<p>Il rapporto documenta, con metodo tecnico ripetibile, il comportamento dei siti indicati rispetto alle scelte dell'utente sul banner di consenso: quali cookie, archivi locali e comunicazioni verso terze parti vengono attivati ${esc(listIt(config.scenari.attivi.map((a) => SCENARIO_TEXT[a] ?? a)))}. Confronta quanto osservato con quanto dichiarato nel banner e nella cookie policy, e segnala gli elementi che meritano verifica, ciascuno con le relative prove (screenshot, registrazioni del traffico, dati grezzi) e i riferimenti normativi pertinenti.</p>
<p>Il controllo è condotto su un campione di pagine e percorsi${withForms ? ', compresi percorsi con moduli' : ''}, ${reps > 1 ? `ripetuto ${reps} volte` : 'eseguito una volta'} con profili di navigazione puliti. Le prove sono conservate con impronta crittografica (SHA-256) che ne consente la verifica di integrità.</p>
${r.review ? `<p>Prima della consegna i rilievi sono stati esaminati sulle prove raccolte.${excluded.length ? ` ${excluded.length === 1 ? 'Un rilievo non accertato è escluso' : `${excluded.length} rilievi non accertati sono esclusi`}, con il motivo, in fondo alla Parte B.` : ''}${unverified.size ? ` ${unverified.size === 1 ? 'Una scheda è indicata' : `${unverified.size} schede sono indicate`} come «da confermare».` : ''}</p>
` : ''}<p>Il rapporto ha natura esclusivamente tecnica e descrittiva: non contiene valutazioni di conformità né indicazioni correttive. Priorità e riferimenti normativi sono una proposta tecnica: la qualificazione giuridica dei fatti rilevati è a cura del DPO.</p>
`);

  if (r.interactive) {
    const executed = new Set(quadro.scenari.filter((x) => x.sites.some((y) => y.state === 'eseguito')).map((x) => x.scenario));
    const count = (get: (x: Facet) => string[]) => {
      const m = new Map<string, number>();
      for (const f of findings) for (const v of new Set(get(facets[f.id]))) m.set(v, (m.get(v) ?? 0) + 1);
      return m;
    };
    const opts = (m: Map<string, number>, label: (v: string) => string, order?: string[]) =>
      [...m]
        .sort((a, b) => (order ? order.indexOf(a[0]) - order.indexOf(b[0]) : b[1] - a[1] || a[0].localeCompare(b[0], 'it')))
        .map(([v, n]) => ({ value: token(v), label: label(v), count: n }));
    const groups: FacetGroup[] = [
      { key: 'sites', title: 'Sito', options: opts(count((x) => x.sites), (v) => v) },
      { key: 'companies', title: 'Fornitore', options: opts(count((x) => x.companies), (v) => v) },
      // solo scenari eseguiti su almeno un sito: la Parte A dichiara gli altri non applicabili
      { key: 'scenarios', title: 'Scenario', options: opts(new Map([...count((x) => x.scenarios)].filter(([v]) => executed.has(v))), (v) => SCENARIO_TEXT[v] ?? v, config.scenari.attivi) },
      { key: 'severity', title: 'Priorità', options: opts(count((x) => [x.severity]), (v) => v, SEV) },
      { key: 'audience', title: 'Pubblico', options: opts(count((x) => x.audience), (v) => v, ['DPO', 'Marketing', 'Sviluppo']) },
    ];
    head.push(toolbarHtml(groups, findings.length));
  }
  partA.push(`<a id="parte-a" class="anchor"></a><h2>Parte A — Il quadro</h2>
<p class="muted">Per chi decide e per chi legge senza entrare nei dettagli: ogni affermazione rimanda a una scheda della Parte B (come riprodurla, prove, norme).</p>
${blockedSites.length ? `<p class="warn"><strong>Accesso intercettato.</strong> Su ${esc(blockedSites.join(', '))} la navigazione è stata intercettata da un sistema anti-bot: le sessioni coinvolte non sono valide e non sono state usate per i rilievi.</p>` : ''}
${unreachable.length ? `<p class="warn"><strong>Pagine non caricate.</strong> ${plural(unreachable.length, '1 sessione non ha potuto caricare il sito', `${unreachable.length} sessioni non hanno potuto caricare il sito`)} (${esc(unreachableSites.join(', '))}), motivo: ${esc([...new Set(unreachable.map((s) => s.unreachable!))].slice(0, 3).join('; '))}: ${plural(unreachable.length, 'non è valida e non è stata usata', 'non sono valide e non sono state usate')} per i rilievi.${allUnreachable.length ? ` Per ${esc(allUnreachable.join(', '))} non ci sono dati: il rapporto non descrive ${allUnreachable.length === 1 ? 'questo sito' : 'questi siti'}.` : ''}</p>` : ''}
${renderQuadroHtml(quadro, { declaredList: r.declared.some((d) => !!d.source), sites: sites.map(host), repetitions: reps, validSessions, banners, vendorCard, cellCard, roleLinks, facets, unverified: r.review ? unverified : undefined })}`);

  // 2. Perimetro e metodo
  appMethod.push(`<a id="app-metodo" class="anchor"></a><h2>Appendice 2 — Metodo e perimetro</h2>
<h3>Come leggere il rapporto</h3>
<ul>
<li><strong>Rilievo</strong>: un fatto osservato che una regola tecnica segnala come meritevole di verifica, con le prove e i riferimenti normativi pertinenti. I rilievi sono numerati (R-001…) e i file di prova ne riportano il numero.</li>
<li><strong>Priorità di verifica</strong> (alta, media, bassa, informativa): l'ordine in cui conviene esaminare i rilievi, definito nella tabella delle regole e modificabile. È una priorità tecnica proposta, non una qualificazione giuridica, che è a cura del DPO.
  <ul><li><em>alta</em>: tracciamenti di marketing, statistica o registrazione delle sessioni prima della scelta o dopo il rifiuto; dati inseriti nei moduli inviati a terze parti;</li>
  <li><em>media</em>: aspetti del banner o dell'informativa che riguardano le modalità della scelta;</li>
  <li><em>bassa</em>: differenze documentali o elementi da classificare;</li>
  <li><em>informativa</em>: contesto utile alla lettura.</li></ul></li>
<li><strong>Forza della prova</strong>: cosa è stato osservato (risorsa scaricata, dati inviati, identificativo scritto nel browser). <strong>Ripetibilità</strong>: in quante delle esecuzioni il fatto si è ripetuto.</li>
</ul>
<h3>Perimetro e protocollo</h3><table class="kv">
${config.committente ? `<tr><td>Committente</td><td>${esc(config.committente)}</td></tr>` : ''}
<tr><td>Titolare dei siti verificati</td><td>${esc(config.cliente)}</td></tr>
<tr><td>Siti</td><td>${esc(config.siti.map((s) => s.url).join(', '))}</td></tr>
${r.configFile ? `<tr><td>Configurazione</td><td><code>${esc(r.configFile)}</code>${r.configSha256 ? `<br><span class="muted">impronta SHA-256 ${esc(r.configSha256)}; il contenuto completo è in <code>manifest.json</code></span>` : ''}</td></tr>` : ''}
<tr><td>Inizio / fine</td><td>${esc(fmt(r.startedAt))} — ${esc(fmt(r.endedAt))}</td></tr>
<tr><td>Orari</td><td>Nei testi del rapporto gli orari sono in ora locale italiana (Europe/Rome) con il fuso indicato (CET ora solare, CEST ora legale). Negli estratti JSON, nei file CSV, nei file HAR e nel <code>manifest.json</code> gli orari sono in UTC (formato ISO 8601, suffisso <code>Z</code>): l'ora italiana è UTC+1 in inverno e UTC+2 in estate.</td></tr>
<tr><td>Strumento</td><td>Scookie ${esc(r.toolVersion)}${r.toolCommit ? ` (codice <code>${esc(r.toolCommit)}</code>)` : ''}; browser ${esc(r.browserVersion)} (${config.browser.canale === 'chromium' ? 'Chromium incluso nello strumento' : `${esc(config.browser.canale)} installato sul computer`}, ${config.browser.headless ? 'senza finestra (headless)' : 'con finestra visibile'}${config.browser.headless && r.sessions.some((s) => s.manual) ? '; navigazioni manuali con finestra visibile' : ''})</td></tr>
<tr><td>User agent</td><td><code>${esc(r.userAgent)}</code>${r.userAgentManual ? `<br><span class="muted">navigazioni manuali (browser con finestra):</span> <code>${esc(r.userAgentManual)}</code>` : ''}${config.browser.uaNormale ? '<br><span class="muted">Esecuzione di controllo: user agent di un browser comune, senza la dichiarazione dello strumento, e browser che non si dichiara automatizzato (navigator.webdriver falso).</span>' : ''}</td></tr>
<tr><td>Lingua / fuso orario</td><td>${esc(config.browser.locale)} / ${esc(config.browser.timezone)}</td></tr>
<tr><td>Paese di uscita</td><td>dichiarato ${esc(r.exit.declared)}; ${r.exit.verified ? `rilevato <strong>${esc(r.exit.country)}</strong> (fonte ${esc(r.exit.source)}; l'indirizzo IP è in <code>manifest.json</code>)` : 'non rilevato'}${config.browser.proxy ? ' — tramite proxy' : ''}<br><span class="muted">${esc(r.exit.note)}</span></td></tr>
<tr><td>Scenari di consenso</td><td>${esc(config.scenari.attivi.join(', '))} — modalità "${esc(config.scenari.modalita)}", ${config.scenari.pagineDopoScelta} pagine visitate dopo la scelta${r.discovery.filter((d) => d.skippedChoice).map((d) => `<br><span class="muted">${esc(host(d.site))}: eseguito solo "nessuna-azione"; scenari con scelta non eseguiti perché nessun banner è comparso in ${nWords(d.skippedChoice!.sessions, 'sessione', 'sessioni')}${d.skippedChoice!.ids?.length ? `; i numeri di sessione ${esc(idRanges(d.skippedChoice!.ids))}, assegnati prima dell'esecuzione, restano quindi senza sessione` : ''}</span>`).join('')}</td></tr>
<tr><td>Ripetizioni</td><td>${reps > 1 ? `ogni scenario ripetuto ${reps} volte, ogni volta con un profilo browser nuovo` : 'ogni scenario eseguito una volta, con un profilo browser nuovo'}</td></tr>
${declaredTest.length || r.typedData?.length ? `<tr><td>Dati di prova</td><td>${dataDiProvaCell(declaredTest, r.typedData ?? [], !!r.defaultIdentity && !config.datiDiProva?.length, !!config.report.mostraDatiDigitati)}</td></tr>` : ''}
<tr><td>Protocollo di osservazione</td><td>Per ogni pagina: caricamento completo, attesa della rete inattiva (max 5 s), attesa fissa di ${config.protocollo.attesaDopoCaricamento} ms${config.protocollo.scroll ? `, movimento del mouse e scroll con la rotella fino a fondo pagina (al massimo 12 passi) e attesa di ${config.protocollo.attesaDopoScroll} ms` : ''}. Sulla prima pagina il banner viene fotografato e l'eventuale scelta avviene <em>prima</em> dello scroll; dopo la scelta si attendono ${config.protocollo.attesaDopoScelta} ms. In tutti gli scenari con scelta il percorso dopo la scelta è lo stesso: si ricarica la pagina di partenza e si visitano le stesse pagine nello stesso ordine; nello scenario di revoca lo stesso percorso si ripete dopo la revoca. Pausa tra sessioni: ${config.protocollo.pausaTraSessioni} ms.</td></tr>
<tr><td>Registrazioni del traffico</td><td>Un file HAR per sessione, con URL, intestazioni, cookie, tempi e corpi delle richieste. Corpi delle risposte: ${config.report.harContenuti === 'tutti' ? 'tutti' : config.report.harContenuti === 'testo' ? 'solo testuali fino a 512 KB (immagini, font e video omessi)' : 'omessi'}${config.report.harCompressi ? ', e solo per le sessioni citate nei rilievi. File compressi (.har.gz): su Mac un doppio clic restituisce il .har, che si apre negli strumenti per sviluppatori del browser' : ''}.</td></tr>
<tr><td>Tabella delle regole e delle norme</td><td>${esc(r.normsPath)}</td></tr>
</table>`);

  appMethod.push('<h3>Pagine e percorsi campionati</h3>');
  // Siti senza scoperta propria: pagine visitate solo durante una navigazione manuale o un percorso registrato
  // partiti da un altro sito (attribuite al sito della pagina)
  const visitedOnly: DiscoveryResult[] = sites
    .filter((s) => !r.discovery.some((d) => d.site === s))
    .map((s) => {
      const from = [...new Set(sessions.filter((x) => x.site === s && x.attributedFrom).map((x) => host(x.attributedFrom!.site)))];
      return { site: s, sitemapUrls: [], found: 0, byType: {}, sample: [], notes: [`Sito non incluso nella configurazione: pagine visitate durante i percorsi di ${from.join(', ')}. I fatti osservati su queste pagine sono attribuiti a questo sito.`] };
    });
  for (const d of [...r.discovery, ...visitedOnly]) {
    if (!d.sample.length && visitedOnly.includes(d)) {
      appMethod.push(`<p><strong>${esc(d.site)}</strong> — ${esc(d.notes[0])}</p>`);
    } else {
    appMethod.push(`<p><strong>${esc(d.site)}</strong> — ${d.found} URL scoperte; tipi: ${esc(Object.entries(d.byType).map(([k, v]) => `${k} (${v})`).join(', ') || '—')}</p>
<table><tr><th>#</th><th>Tipo</th><th>Origine</th><th>URL</th></tr>${d.sample.map((p, i) => `<tr><td>${i + 1}</td><td>${esc(p.type)}</td><td>${esc(p.source)}</td><td>${esc(p.url)}</td></tr>`).join('')}</table>
${d.notes.length ? `<ul class="muted">${d.notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>` : ''}`);
    }
    // Navigazione manuale dell'operatore: istruzioni, pagine percorse e come si è conclusa
    for (const s of sessions.filter((x) => x.site === d.site && x.manual)) {
      const m = s.manual!;
      const end = m.endedBy === 'operatore' ? "conclusa dall'operatore" : m.endedBy === 'tempo' ? 'interrotta allo scadere del tempo massimo' : 'interrotta: finestra chiusa';
      appMethod.push(`<p><strong>Navigazione manuale</strong> — sessione ${esc(s.id)}, scenario "${esc(s.scenario)}", ${end} dopo ${m.seconds} s. Istruzioni date all'operatore: "${esc(m.instructions)}".${s.attributedFrom ? ` Pagine della navigazione per ${esc(host(s.attributedFrom.site))} che si trovano su questo sito.` : ''}${!s.attributedFrom && manualIncomplete(m) ? ' <strong>Probabilmente incompleta</strong> (breve o con una sola pagina): i fatti che ne derivano vanno confermati ripetendola.' : ''}</p>
<ol class="muted">${m.pages.map((u) => `<li>${esc(u)}</li>`).join('')}</ol>${m.otherBanners?.length ? `<p class="muted"><strong>Banner su altri siti raggiunti nella navigazione:</strong></p><ul class="muted">${m.otherBanners.map((b) => `<li>${esc(b.host)}: ${b.outcome === 'eseguito' ? `scelta eseguita (${esc(b.method ?? '')})` : b.outcome === 'non-gestito' ? 'banner visibile, nessuna scelta (scenario senza azione)' : 'scelta non eseguita da Scookie: i fatti su quel sito vanno letti con cautela'}</li>`).join('')}</ul>` : ''}`);
    }
    // Percorso registrato in una navigazione manuale precedente e rigiocato in automatico
    const replays = sessions.filter((x) => x.site === d.site && x.replay);
    if (replays.length) {
      const rp = replays[0].replay!;
      const ok = replays.filter((x) => !x.replay!.stoppedAt).length;
      appMethod.push(`<p><strong>Percorso registrato</strong> — registrato ${sessions.some((x) => x.id === rp.fromSession) ? 'in questa rilevazione' : 'in una rilevazione precedente'}, il ${esc(new Date(rp.recordedAt).toLocaleDateString('it-IT'))} (sessione ${esc(rp.fromSession)}${sessions.some((x) => x.id === rp.fromSession) ? '' : ' di quella rilevazione'}, ${rp.stepsTotal} azioni dell'operatore) e rigiocato in automatico dopo la scelta in ${nWords(replays.length, 'sessione', 'sessioni')}: completo in ${ok} su ${replays.length}.${ok < replays.length ? ` Interruzioni: ${esc([...new Set(replays.filter((x) => x.replay!.stoppedAt).map((x) => x.replay!.stoppedAt!))].join('; '))}.` : ''}</p>
<ol class="muted">${rp.pages.map((u) => `<li>${esc(u)}</li>`).join('')}</ol>`);
    }
  }

  // Come si contano le sessioni: il totale e le sue parti, calcolati dai dati (non scritti a mano)
  {
    const validList = sessions.filter((x) => !x.blocked && !x.unreachable);
    const kind = (x: SessionResult) => (x.manual ? 'manuali' : x.replay ? 'con percorso registrato rigiocato' : 'automatiche');
    const perScenario = new Map<string, number>();
    for (const x of validList) perScenario.set(x.scenario, (perScenario.get(x.scenario) ?? 0) + 1);
    const perKind = new Map<string, number>();
    for (const x of validList) perKind.set(kind(x), (perKind.get(kind(x)) ?? 0) + 1);
    const noAction = validList.filter((x) => x.scenario === 'nessuna-azione');
    // per sito: sessioni dello scenario senza azione = pagine del campione × ripetizioni
    const noActionBySite = [...new Set(noAction.map((x) => x.site))].map((site) => {
      const list = noAction.filter((x) => x.site === site);
      const pages = new Set(list.map((x) => x.pages[0])).size;
      return `${host(site)}: ${list.length} ${list.length === 1 ? 'sessione' : 'sessioni'}${pages * reps === list.length && reps > 1 ? ` (${pages} pagine × ${reps} ripetizioni)` : ` (${pages} ${pages === 1 ? 'pagina' : 'pagine'})`}`;
    });
    // scenari con scelta: sessioni automatiche (una per sito e ripetizione) e sessioni manuali in più
    const choiceScenarios = [...perScenario.keys()].filter((k) => k !== 'nessuna-azione');
    const choiceText = choiceScenarios.map((k) => {
      const auto = validList.filter((x) => x.scenario === k && !x.manual).length;
      const man = validList.filter((x) => x.scenario === k && x.manual).length;
      const nav = validList.filter((x) => x.scenario === k && x.manual && !x.attributedFrom).length;
      return `${k} ${auto}${man ? ` + ${man} ${man === 1 ? 'manuale' : 'manuali'}${nav !== man ? ` (${nav} ${nav === 1 ? 'navigazione guidata' : 'navigazioni guidate'})` : ''}` : ''}`;
    });
    // una navigazione guidata che attraversa due siti diventa una sessione per sito: si dice quante sono le navigazioni
    const manualAll = validList.filter((x) => x.manual);
    const navigations = manualAll.filter((x) => !x.attributedFrom).length;
    const split = manualAll.length - navigations;
    const repeatedNav = manualAll.some((x) => x.manual?.repeated);
    const invalid = sessions.length - validList.length;
    appMethod.push(`<h3>Come si contano le sessioni</h3>
<p>Una <strong>sessione</strong> è una visita fatta con un profilo di browser nuovo e vuoto (nessun cookie, nessun archivio locale), in un solo scenario, da cui si ricavano cookie, richieste di rete e screenshot. Le sessioni sono ${validList.length} valide${invalid ? ` (più ${invalid} non valide, escluse dai rilievi: ${esc(sessions.filter((x) => x.blocked || x.unreachable).map((x) => x.blocked ? 'verifica anti-bot' : 'pagina non caricata').filter((v, i, a) => a.indexOf(v) === i).join(', '))})` : ''}: ${esc([...perKind].map(([k, n]) => `${n} ${k}`).join(', '))}.${split ? ` Le sessioni manuali vengono da ${navigations} ${navigations === 1 ? 'navigazione guidata' : 'navigazioni guidate'}: ${split === 1 ? "una è passata da un sito all'altro ed è divisa in una sessione per sito, ma resta una sola visita" : `${split} sono passate da un sito all'altro e sono divise in una sessione per sito, ma ciascuna resta una sola visita`}.` : ''}</p>
<ul>
<li><strong>Scenario "nessuna-azione"</strong> (${perScenario.get('nessuna-azione') ?? 0} sessioni): una sessione per ogni pagina del campione e per ogni ripetizione, quindi per sito ${esc(noActionBySite.join('; '))}. Il banner non viene toccato: è lo stato di chi arriva e non sceglie.</li>
<li><strong>Scenari con scelta</strong> (${validList.length - (perScenario.get('nessuna-azione') ?? 0)} sessioni${choiceText.length ? `: ${esc(choiceText.join(', '))}` : ''}): in modalità "${esc(config.scenari.modalita)}" una sessione automatica per sito, scenario e ripetizione; le sessioni manuali (navigazione guidata dall'operatore) sono in più. Comprende la pagina di partenza, la scelta sul banner e le pagine visitate dopo la scelta (fino a ${config.scenari.pagineDopoScelta}).</li>
<li><strong>Ripetizioni</strong>: ${reps > 1 ? `ogni scenario è eseguito ${reps} volte; le sessioni di una ripetizione non condividono nulla con le altre` : 'ogni scenario è eseguito una volta'}. ${repeatedNav ? "Le navigazioni guidate fatte come ripetizione (percorso registrato non rigiocabile) contano tra le ripetizioni del loro scenario." : 'Le sessioni manuali non si ripetono, salvo percorsi registrati che si rigiocano in automatico.'}</li>
<li>Una sessione ripetuta per un errore (banner non comparso, connessione caduta) conta una volta: l'originale resta nei dati (<code>sessioniScartate</code>).</li>
</ul>`);
  }

  appMethod.push(`<h3>Interazione con il banner</h3><p>Per ogni sito e scenario: gestori del consenso riconosciuti, metodo che ha eseguito la scelta (selettori indicati, adattatore del gestore, riconoscimento dei testi, API del gestore) e verifica dello stato del consenso registrato dopo la scelta.</p>
<p class="muted">Una riga per sito e scenario; tra parentesi il numero di sessioni con quel valore. Il dettaglio di ogni sessione (pagine, clic, verifica) è in <code>sessioni.csv</code>.</p>
<table><tr><th style="width:24%">Sito · scenario</th><th style="width:10%">Sessioni</th><th style="width:16%">Gestore / banner</th><th style="width:16%">Metodo</th><th>Esito (esempio)</th><th style="width:14%">Verifica</th></tr>
${sessionRows(sessions)
  .map(
    (g) => `<tr><td>${esc(host(g.s.site))}<br><span class="muted">${esc(g.s.scenario)}${g.s.manual ? ' · navigazione manuale' : g.s.replay ? ' · percorso registrato' : ''}</span></td><td>${g.n}<br><span class="muted">${esc(g.pages)} pag.</span></td><td>${esc(g.cmps.join('; '))}<br><span class="muted">banner ${esc(g.banner.join('; '))}</span></td>
<td>${esc(g.method.join('; '))}</td><td>${esc(g.outcome.join('; '))}<br><span class="muted">${esc(g.s.interaction.detail)}</span></td><td>${esc(g.verification.join('; '))}</td></tr>`,
  )
  .join('')}</table>`);

  const retried = sessions.filter((s) => s.retryOf);
  if (retried.length) {
    appMethod.push(`<p><strong>Sessioni ripetute.</strong> Quando un sito mostra il banner in alcune sessioni e non in altre, o la connessione cade, la sessione viene ripetuta una volta. La sessione sostituita (o la ripetizione, se non è riuscita) resta nei dati (<code>dati.json</code>, voce <code>sessioniScartate</code>) e nelle evidenze.</p>
<ul>${retried.map((s) => `<li>${esc(s.retryOf)} → ${esc(s.id)}: ${esc(s.errors[0] ?? '')}</li>`).join('')}</ul>`);
  }
  const policyCell = (d: (typeof r.declared)[number]) =>
    d.policy?.url ? `<br><span class="muted">pagina usata: ${esc(d.policy.url)} (trovata come ${esc(d.policy.how ?? '—')})</span>` : d.policy ? `<br><span class="muted">nessuna pagina di informativa raggiungibile (${d.policy.tried.length} indirizzi provati)</span>` : '';
  appMethod.push(`<h3>Elenco dichiarato</h3><p class="muted">Fonte dell'elenco dei cookie dichiarati dal sito, usato per il confronto nell'appendice 1.</p><table><tr><th>Sito</th><th>Fonte</th><th>Voci</th><th>Note</th></tr>${r.declared
    .map((d) => {
      const t = d.textual;
      const src = d.source ?? (t ? `testuale (${nWords(t.vendors.length, 'fornitore citato', 'fornitori citati')})` : 'non disponibile');
      const quotes = t ? `<ul class="muted">${[...t.vendors.map((v) => `${v.name}: "${v.quote}"`), ...t.claims.map((c) => `${CLAIM_LABEL[c.claim]}: "${c.quote}"`)].map((q) => `<li>${esc(q)}</li>`).join('')}</ul>` : '';
      return `<tr><td>${esc(d.site)}</td><td>${esc(src)}${policyCell(d)}</td><td>${t ? t.vendors.length : d.items.length}</td><td>${esc(d.note ?? '')}${quotes}</td></tr>`;
    })
    .join('')}</table>`);

  // Parte B: schede tecniche, una per fatto o causa, con struttura fissa
  partB.push(`<a id="parte-b" class="anchor"></a><h2>Parte B — Schede tecniche</h2>
<p>Una scheda per fatto o per causa, numerata (R-001…, numeri stabili: i file di prova ne riportano il numero). Ogni scheda ha sempre le stesse sette parti: 1 Fatto, 2 Come riprodurlo, 3 Da dove nasce, 4 Dove, 5 Forza della prova e ripetibilità, 6 Prove, 7 Riferimenti normativi. Le schede delle aziende con più strumenti (per esempio Google) sono riunite in una sola, con una sottosezione per strumento.</p>
<h3>Schede per sito e priorità di verifica</h3>
<table class="sortable"><tr><th style="width:30%">Sito / dominio</th>${SEV.map((s) => `<th>${sevBadge(s)}</th>`).join('')}<th>Totale</th></tr>
${[...bySite].map(([site, fs]) => `<tr><td>${esc(site)}</td>${SEV.map((s) => `<td>${fs.filter((f) => f.severity === s).length}</td>`).join('')}<td>${fs.length}</td></tr>`).join('')}</table>
${findings.some((f) => (f.sites?.length ?? 1) > 1) ? `<p class="muted">Una scheda che riguarda più siti (es. lo stesso fatto su www e app) è contata su ciascuno: per questo la somma per sito (${[...bySite.values()].reduce((a, fs) => a + fs.length, 0)}) supera il numero delle schede (${findings.length}).</p>` : ''}
<h3>Schede per tipo</h3>
<table class="sortable"><tr><th style="width:46%">Tipo</th><th style="width:10%">Numero</th><th>Schede</th></tr>${[...byRule]
    .map(([t, fs]) => `<tr><td>${esc(t)}</td><td>${fs.length}</td><td>${fs.map((f) => `<a href="#${f.id}">${f.id}</a>`).join(', ')}</td></tr>`)
    .join('')}</table>`);
  if (!findings.length) partB.push('<p>Nessun rilievo dalle regole attive.</p>');
  const firstSentence = (t: string) => {
    const x = t.replace(/\s+/g, ' ').trim();
    return /^(.+?[.!?])(\s|$)/.exec(x)?.[1] ?? x;
  };
  const textOf = (f: Finding) => (f.evidenceLevel ? `${EVIDENCE_LABEL[f.evidenceLevel]}${f.evidenceExtra ? `; inoltre ${f.evidenceExtra}` : ''}.${f.evidenceCaveat ? ` Prova più debole: ${f.evidenceCaveat}.` : ''}` : 'Forza della prova non determinata.');
  const detailsOf = (f: Finding) =>
    f.details.length ? `<ul>${f.details.slice(0, 40).map((d) => `<li>${esc(trunc(d, 220))}</li>`).join('')}${f.details.length > 40 ? `<li class="muted">… altri ${f.details.length - 40} (elenco completo negli allegati: dati.json e CSV)</li>` : ''}</ul>` : '';
  /** Valori molto lunghi (indirizzi di raccolta) abbreviati nel testo: l'estratto completo è nel file indicato. */
  const shortJson = (v: unknown): unknown => (typeof v === 'string' ? trunc(v, 260) : Array.isArray(v) ? v.map(shortJson) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, shortJson(x)])) : v);
  const excerptOf = (f: Finding) => {
    if (!f.requestExcerpt) return '';
    const file = f.evidence.find((e) => e.file.endsWith('.json'))?.file;
    return `<p><strong>Estratto della richiesta</strong> (valori lunghi abbreviati; ${file ? `estratto completo in <code>${esc(file)}</code>, ` : ''}richiesta completa nel file HAR):</p><pre>${esc(JSON.stringify(shortJson(f.requestExcerpt), null, 2))}</pre>`;
  };
  /** Cosa mostra ciascuna immagine, in parole: la didascalia non attribuisce all'immagine ciò che si legge solo nel traffico. */
  const SHOT_TEXT: Record<string, string> = {
    '1-banner': 'il banner al caricamento della pagina',
    '2-dopo-scelta': 'la pagina subito dopo la scelta sul banner',
    '3-fine': 'la pagina a fine percorso',
    '3-footer': 'il piè di pagina',
    '4-preferenze': 'il secondo livello del banner (preferenze)',
    '4-dopo-revoca': 'la pagina dopo la revoca',
    '4a-dopo-clic-comando-revoca': 'ciò che si apre dopo il clic sul comando di revoca',
    '5-fine-revoca': 'la pagina a fine percorso dopo la revoca',
  };
  /** Regole il cui fatto si vede nell'immagine (struttura del banner, comando di revoca); per le altre il fatto è nel traffico di rete o nei cookie. */
  const VISUAL = new Set(['struttura-banner', 'evidenza-asimmetrica', 'rifiuto-non-al-primo-livello', 'categorie-preattivate', 'categorie-non-presentate', 'revoca-non-trovata', 'revoca-non-eseguibile', 'banner-assente']);
  /** Immagini dello stesso sito e scenario (anche di altre ripetizioni): se ne mostra una sola per scheda, le altre si elencano. */
  const shotKey = (file: string) => file.replace(/S\d+_/, '').replace(/-r\d+(?=_)/, '').replace(/_[^_]+\.png$/, '');
  let shown = new Set<string>();
  // Screenshot identici (stessa impronta) in sessioni di scenari diversi: non mostrano lo stato del sito (pagina vuota,
  // di errore o di servizio) e non si portano come prova
  const scenarioOfShot = (f: string) => /^evidenze\/(?:rilievi\/R-\d+_)?S\d+_[^_]+_([a-z-]+?)(?:-manuale|-r\d+|-bis|_)/.exec(f)?.[1] ?? '';
  const shaScenarios = new Map<string, Set<string>>();
  for (const f of r.files.filter((x) => x.path.endsWith('.png') && !x.path.startsWith('evidenze/rilievi/'))) shaScenarios.set(f.sha256, new Set([...(shaScenarios.get(f.sha256) ?? []), scenarioOfShot(f.path)]));
  // solo la pagina di fine percorso: il banner all'arrivo è identico in tutte le sessioni per natura
  const uninformative = (file: string) => /3-fine\.png$/.test(file) && (shaScenarios.get(hashes.get(file) ?? '')?.size ?? 0) > 1;
  const shotsOf = (p: Finding) => {
    const blank = p.evidence.filter((e) => e.file.endsWith('.png') && uninformative(e.file));
    const all = p.evidence.filter((e) => e.file.endsWith('.png') && !blank.includes(e));
    const images: typeof all = [];
    for (const e of all) {
      if (shown.has(shotKey(e.file))) continue;
      shown.add(shotKey(e.file));
      images.push(e);
    }
    const rest = all.filter((e) => !images.includes(e));
    const note = VISUAL.has(p.ruleId) ? '' : ' Il fatto non si vede nell\'immagine: si legge nel traffico di rete e nei cookie (estratto e file HAR).';
    // senza banner sul sito la prima immagine mostra solo la pagina all'arrivo
    const shotText = (e: Finding['evidence'][number]) => (e.label === '1-banner' && (bannerless.has(p.site) || [...bannerless].some((x) => e.file.includes(`_${host(x)}_`))) ? "la pagina all'arrivo: nessun banner" : (SHOT_TEXT[e.label] ?? e.label));
    const cap = (e: Finding['evidence'][number]) => `${esc(shotText(e))} — <code>${esc(e.file)}</code>${hashes.get(e.file) ? ` · SHA-256 ${esc(hashes.get(e.file)!.slice(0, 16))}…` : ''}`;
    return `${images.length ? `<div class="shots">${images.map((e) => `<figure><img src="${esc(e.file)}" alt="${esc(shotText(e))}"><figcaption>${cap(e)}</figcaption></figure>`).join('')}</div><p class="muted">${esc(note.trim())}</p>` : ''}${rest.length ? `<p class="muted">Altri screenshot equivalenti (altre ripetizioni o già riportati sopra), non ripetuti: ${rest.map((e) => `<code>${esc(e.file)}</code>`).join(', ')}.</p>` : ''}${blank.length ? `<p class="muted">Screenshot di fine percorso non usati come prova: sono identici (stessa impronta) in sessioni con scelte diverse, quindi non mostrano quale scelta è stata fatta: ${blank.map((e) => `<code>${esc(e.file)}</code>`).join(', ')}.</p>` : ''}`;
  };
  /** I file HAR sono citati senza estensione di compressione: il file in cartella è .har.gz. */
  const realPath = (file: string) => (hashes.has(file) ? file : hashes.has(`${file}.gz`) ? `${file}.gz` : file);
  const filesOf = (ev: Finding['evidence']) => {
    const others = ev.filter((e) => !e.file.endsWith('.png'));
    return others.length ? `<table><tr><th>File di prova</th><th>SHA-256</th></tr>${others.map((e) => `<tr><td><code>${esc(realPath(e.file))}</code><br><span class="muted">${esc(e.label)}</span></td><td><code>${esc(hashes.get(realPath(e.file)) ?? 'non calcolata: file non presente nell\'elenco dei file')}</code></td></tr>`).join('')}</table>` : '';
  };
  /** Siti a cui si riferisce una sezione: le righe dello stesso momento su siti diversi devono dire quale sito. */
  const partHosts = (p: Finding) => [...new Set((p.sites?.length ? p.sites : [p.site]).map(host))].join(', ');
  const idList = (ids: string[]) => (ids.length > 7 ? `${ids.slice(0, 6).join(', ')} e altre ${ids.length - 6}` : ids.join(', '));
  // nella versione interattiva le prove (la parte più lunga) sono ripiegate; nel rapporto e nel PDF restano aperte
  const sec = (n: number, title: string, body: string) =>
    r.interactive && n === 6 ? `<details class="sec"><summary><h4>${n}. ${title}</h4></summary>${body}</details>` : `<div class="sec"><h4>${n}. ${title}</h4>${body}</div>`;
  for (const f of findings) {
    shown = new Set<string>();
    const rv = reviewOf(f);
    // Revisione: le note di revisione.csv sono di lavoro (promemoria, domande ai colleghi) e non vanno al committente.
    // Nel rapporto compaiono l'indicazione «da confermare» e, solo se la nota comincia con «Nel rapporto:», il testo che
    // segue, scritto per chi legge.
    const forClient = publicNote(rv?.nota);
    const review = unverified.has(f.id)
      ? `<p class="muted"><span class="unverified">da confermare</span>${forClient ? ` ${esc(forClient)}` : ''}</p>`
      : forClient
        ? `<p class="muted"><strong>Nota di revisione.</strong> ${esc(forClient)}</p>`
        : '';
    const norms = f.norms.length ? `<p class="muted">Norme pertinenti indicate dallo strumento, senza qualificare il fatto: la qualificazione giuridica è a cura del DPO.</p><ul>${f.norms.map((n) => `<li>${n.url ? `<a href="${esc(n.url)}">${esc(n.title)}</a>` : esc(n.title)} — ${esc(n.reference)}</li>`).join('')}</ul>` : '<p class="muted">Nessun riferimento normativo collegato a questa scheda.</p>';
    const unverifiable = f.unverifiable?.length ? `<p><strong>Condizioni rilevanti non verificabili dal browser.</strong></p><ul>${f.unverifiable.map((u) => `<li>${esc(u)}</li>`).join('')}</ul>` : '';
    const isVendor = !!f.parts?.length;
    const ps = isVendor ? f.parts! : [f];
    const toolOf = (p: Finding) => p.subjects?.[0] ?? f.subjects?.[0] ?? '';
    const byTool = groupBy(ps, toolOf);
    const multiTool = byTool.size > 1;
    const label = (p: Finding) => (isVendor ? momentLabel(p) : p.scenario ? (SCENARIO_TEXT[p.scenario] ?? p.scenario) : p.ruleTitle);
    const tag = (p: Finding) => [multiTool ? toolOf(p) : '', isVendor ? label(p) : '', partHosts(p)].filter(Boolean).join(' · ');
    // 1 Fatto
    const fatto = `<p class="fatto"><strong>${esc(firstSentence(f.headline ?? f.description))}</strong></p>
<p class="muted">Priorità tecnica proposta: ${sevBadge(f.severity)}${isVendor ? ' (la più alta tra i momenti)' : ''} — qualificazione giuridica a cura del DPO</p>
${isVendor ? `<p>${esc(f.description)}</p><table><tr>${multiTool ? '<th>Strumento</th>' : ''}<th>Momento</th><th>Sito</th><th>Priorità</th><th>Fatto osservato</th><th>Osservato in</th></tr>${ps.map((p) => `<tr>${multiTool ? `<td>${esc(toolOf(p))}</td>` : ''}<td>${esc(momentLabel(p))}</td><td>${esc(partHosts(p))}</td><td>${sevBadge(p.severity)}</td><td>${esc(p.headline ?? p.ruleTitle)}</td><td>${p.repeats ? esc(repeatsShort(p.repeats)) : '—'}</td></tr>`).join('')}</table>` : firstSentence(f.description) === f.description.trim() ? '' : `<p>${esc(f.description)}</p>`}${review}${unverifiable}`;
    // 2 Come riprodurlo: i passi comuni una volta, poi i passi di ogni momento e sito, con ciò che si osserva per strumento
    const repro = ps.map((p) => ({ p, r: reproduction(p, ctx) }));
    // `when` separa i fatti visti solo dopo l'apertura delle preferenze, che hanno passi diversi a parità di scenario
    const groups = groupBy(repro, (x) => `${host(x.p.site)}|${scenarioToReproduce(x.p) ?? ''}|${x.r.when}`);
    const comeRiprodurlo = `<ol>${repro[0].r.steps.slice(0, 2).map((x) => `<li>${esc(x)}</li>`).join('')}</ol>${[...groups.values()]
      .map((g) => {
        const byT = new Map<string, string>();
        for (const x of g) if (x.r.cookies && !byT.has(toolOf(x.p))) byT.set(toolOf(x.p), x.r.cookies);
        const hostsAll = [...new Set(g.flatMap((x) => x.r.hosts))].slice(0, 6);
        return `<p><strong>${esc([isVendor ? momentLabel(g[0].p) : '', partHosts(g[0].p)].filter(Boolean).join(' · '))}</strong></p><ol start="3">${g[0].r.steps.slice(2).map((x) => `<li>${esc(x)}</li>`).join('')}</ol>
<p class="muted">Cosa si osserva:</p><ul>${[...byT].map(([t, c]) => `<li>Application → Cookies → host del sito: ${multiTool ? `<strong>${esc(t)}</strong>, ` : ''}cerca ${esc(c)}.</li>`).join('')}${hostsAll.length ? `<li>Network → campo Filter: ${hostsAll.map((h) => `«${esc(h)}»`).join(', ')}; guarda le richieste partite ${esc(g[0].r.when)} (colonne Time e Initiator).</li>` : ''}${!byT.size && !hostsAll.length ? '<li>Confronta con la descrizione del fatto e con gli screenshot indicati in «Prove»: in Network e Application → Cookies si vede lo stesso stato.</li>' : ''}</ul>`;
      })
      .join('')}`;
    // 3 Da dove nasce
    // il testo «origine non disponibile» di una parte non vale se un'altra parte dello stesso strumento l'origine la dice
    const fallback = (l: string) => l === ORIGIN_UNAVAILABLE || l === ORIGIN_NO_REQUESTS;
    const originBy = [...byTool].map(([tool, list]) => {
      const all = [...new Set(list.flatMap((p) => origin(p, ctx)))];
      const real = all.filter((l) => !fallback(l));
      // senza nessuna origine: un solo testo, quello delle richieste se ce ne sono
      return [tool, real.length ? real : all.includes(ORIGIN_UNAVAILABLE) ? [ORIGIN_UNAVAILABLE] : all] as [string, string[]];
    });
    // le righe uguali per più strumenti (stesso contenitore, stesse pagine) si dicono una volta sola
    const sharedLines = multiTool ? [...new Set(originBy.flatMap(([, ls]) => ls))].filter((l) => originBy.filter(([, ls]) => ls.includes(l)).length > 1) : [];
    const nasce = `${sharedLines.length ? `<p><strong>Comune a più strumenti</strong></p><ul>${sharedLines.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>` : ''}${originBy
      .map(([tool, lines]) => {
        const own = lines.filter((l) => !sharedLines.includes(l));
        return own.length ? `${multiTool ? `<p><strong>${esc(tool)}</strong></p>` : ''}<ul>${own.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>` : '';
      })
      .join('')}`;
    // 4 Dove
    const doveRows = [...groupBy(ps, (p) => `${toolOf(p)}|${isVendor ? momentLabel(p) : ''}`).values()].map((list) => {
      const ws = list.map((p) => placeOf(p, ctx));
      const u = (xs: string[][]) => [...new Set(xs.flat())];
      return { tool: toolOf(list[0]), moment: isVendor ? momentLabel(list[0]) : '', scenarios: u(ws.map((w) => w.scenarios)), sites: u(ws.map((w) => w.sites)), pages: u(ws.map((w) => w.pages)).slice(0, 5), sessions: u(ws.map((w) => w.sessions)) };
    });
    const dove = `<table><tr>${multiTool ? '<th style="width:12%">Strumento</th>' : ''}<th style="width:16%">Momento / scenario</th><th style="width:13%">Siti</th><th style="width:43%">Pagine</th><th>Sessioni</th></tr>${doveRows
      .map((w) => `<tr>${multiTool ? `<td>${esc(w.tool)}</td>` : ''}<td>${esc(w.moment)}${w.scenarios.length ? `<br><span class="muted">scenario ${esc(w.scenarios.join(', '))}</span>` : ''}</td><td>${esc(w.sites.join(', '))}</td><td>${w.pages.length ? w.pages.map((u) => esc(trunc(u, 90))).join('<br>') : '—'}</td><td>${esc(idList(w.sessions))}</td></tr>`)
      .join('')}</table><p class="muted">Sessioni indicate con il codice breve (S001…): il nome completo dei file è in <code>sessioni.csv</code> e negli allegati.</p>`;
    // 5 Forza e ripetibilità
    const forza = `<ul>${ps.map((p) => `<li>${ps.length > 1 ? `<strong>${esc(tag(p))}</strong>: ` : ''}${esc(ps.length > 1 ? textOf(p) : textOf(p).charAt(0).toUpperCase() + textOf(p).slice(1))} <strong>Ripetibilità:</strong> ${p.repeats ? esc(repeatsText(p.repeats)) : reps <= 1 ? 'non determinata (ogni scenario è stato eseguito una sola volta).' : 'non determinata.'}</li>`).join('')}</ul>`;
    // 6 Prove
    const prove = ps
      .map((p) => `<div class="part">${ps.length > 1 ? `<h5>${esc(tag(p))}</h5>` : ''}${ps.length > 1 || isVendor ? `<p class="muted">${esc(p.ruleTitle)}</p>${p.details.length ? '' : `<p>${esc(p.description)}</p>`}` : ''}${detailsOf(p)}${shotsOf(p)}${excerptOf(p)}${filesOf(p.evidence)}</div>`)
      .join('');
    const fx = facets[f.id];
    partB.push(`<div class="card ${f.severity}" id="${f.id}" data-sites="${esc(tokens(fx.sites))}" data-companies="${esc(tokens(fx.companies))}" data-scenarios="${esc(tokens(fx.scenarios))}" data-severity="${esc(token(f.severity))}" data-audience="${esc(tokens(fx.audience))}"><h3><a class="up" href="#parte-a">↑ Parte A</a>${f.id} · ${isVendor ? `Tracciamenti di ${esc(f.subjects?.[0] ?? '')}` : `${esc(f.ruleTitle)}${RULE_MOMENT[f.ruleId] && f.subjects?.[0] ? `: ${esc(f.subjects[0])}` : ''}`}</h3>
${sec(1, 'Fatto', fatto)}${sec(2, 'Come riprodurlo', comeRiprodurlo)}${sec(3, 'Da dove nasce', nasce)}${sec(4, 'Dove', dove)}${sec(5, 'Forza della prova e ripetibilità', forza)}${sec(6, 'Prove', prove)}${sec(7, 'Riferimenti normativi', norms)}</div>`);
  }

  if (excluded.length) {
    partB.push(`<!--escluse--><h3>Rilievi esclusi dopo la revisione manuale</h3><p class="muted">Segnalati dalle regole ma giudicati falsi positivi da chi ha revisionato il rapporto; restano nei dati (dati.json, rilievi.csv).</p>
<table><tr><th>Rilievo</th><th>Regola</th><th>Sito</th><th>Motivo</th></tr>${excluded.map((f) => `<tr><td>${esc(f.id)}</td><td>${esc(f.ruleTitle)}</td><td>${esc(f.site)}</td><td>${esc(publicNote(reviewOf(f)!.nota, true) || 'non indicato')}</td></tr>`).join('')}</table><!--/escluse-->`);
  }

  // 4. Inventario e confronto con l'elenco dichiarato
  appInv.push(`<a id="app-inventario" class="anchor"></a><h2>Appendice 1 — Inventario e confronto con l'elenco dichiarato</h2>
<p>Tutti i cookie e le terze parti osservati nelle sessioni valide, con il confronto con l'elenco dichiarato dal sito (appendice 2). L'elenco completo, anche degli archivi locali, è in <code>cookie.csv</code>, <code>storage.csv</code>, <code>richieste.csv</code> e <code>confronto-dichiarati.csv</code>.</p>
<table><tr><th>Sito</th><th>Osservati e dichiarati</th><th>Osservati, non dichiarati</th><th>Dichiarati, non osservati</th></tr>${sites
    .map((site) => {
      const rows = r.comparison.filter((c) => c.site === site);
      const has = r.declared.some((d) => d.site === site && d.source);
      const n = (st: string) => rows.filter((c) => c.status === st).length;
      const textual = r.declared.find((d) => d.site === site)?.textual;
      return `<tr><td>${esc(site)}</td>${has ? `<td>${n('dichiarato')}</td><td>${n('non-dichiarato')}</td><td>${n('dichiarato-non-osservato')}</td>` : textual ? '<td colspan="3" class="muted">solo dichiarazione testuale: confronto per fornitore qui sotto</td>' : '<td colspan="3" class="muted">elenco dichiarato non disponibile: confronto non eseguito</td>'}</tr>`;
    })
    .join('')}</table>`);
  for (const d of r.declared.filter((x) => x.textual && sites.includes(x.site))) {
    const cmp = compareTextual(sessions.filter((s) => s.site === d.site && !s.blocked && !s.unreachable), d.textual!);
    appInv.push(`<h3>${esc(d.site)} — confronto testuale con l'informativa</h3><p class="muted">L'informativa (${esc(d.textual!.url)}) non ha tabelle di cookie: il confronto è per fornitore citato nel testo, ed è meno preciso del confronto per nome di cookie.</p>
<table><tr><th>Fornitore</th><th>Esito</th><th>Osservato / citazione</th></tr>${cmp.rows.map((x) => `<tr><td>${esc(x.vendor)}</td><td>${esc(x.status)}</td><td>${esc(x.note)}</td></tr>`).join('')}</table>
${cmp.claims.length ? `<ul>${cmp.claims.map((c) => `<li>Affermazione ${esc(c)}</li>`).join('')}</ul>` : ''}`);
  }
  const declaredStatus = new Map(r.comparison.map((c) => [`${c.site}|${c.name}|${c.domain}`, c]));
  // Siti senza alcun meccanismo di consenso: le colonne "prima della scelta" diventano "senza banner"
  const noBanner = noBannerSites(sessions.filter((s) => !s.blocked && !s.unreachable));
  for (const site of sites) {
    // L'inventario usa solo le sessioni valide (non intercettate da sistemi anti-bot).
    const ss = sessions.filter((s) => s.site === site && !s.blocked && !s.unreachable);
    const nb = noBanner.has(site);
    const beforeCol = nb ? 'Senza banner' : 'Prima della scelta';
    // "Dopo rifiuto": 0 (o "no") se il rifiuto è stato eseguito e l'elemento non c'era; "n/a" se il rifiuto non è
    // stato eseguito (nessun banner, comando non trovato, sessioni non valide)
    const rejected = ss.some((s) => s.scenario === 'rifiuta' && s.interaction.outcome === 'eseguito');
    const naNote = `<p class="muted">Colonna "Dopo rifiuto": un numero (o "sì", "rinnovato", "ancora presente") se l'elemento è stato osservato dopo il rifiuto; 0 (o "no") se il rifiuto è stato eseguito e l'elemento non è comparso; <strong>n/a</strong> se il rifiuto non è stato eseguito${!rejected ? (nb ? ' (qui: nessun banner)' : ' (qui: comando di rifiuto non trovato o sessioni non valide)') : ''}.</p>`;
    // Richieste prima della scelta, per momento. La terza colonna c'è solo se nel sito qualcosa parte dopo l'apertura
    // delle preferenze: le rilevazioni precedenti non distinguono questo momento
    const withPrefs = ss.some((s) => s.requests.some((q) => q.phase === 'prima' && q.stage === 'preferenze'));
    const preCounts = (qs: SessionResult['requests']) => {
      const n = (stage: 'scroll' | 'preferenze') => qs.filter((q) => q.phase === 'prima' && q.stage === stage).length;
      return `${qs.filter((q) => q.stage === 'caricamento').length} / ${n('scroll')}${withPrefs ? ` / ${n('preferenze')}` : ''}`;
    };
    // Dopo il rifiuto: scritto dopo la scelta ("sì"), già presente e riscritto ("rinnovato"), solo rimasto ("ancora presente")
    const AFTER = ['', 'ancora presente', 'rinnovato', 'sì'] as const;
    const cookies = new Map<string, { c: SessionResult['cookies'][number]; scen: Set<string>; pre: Set<'al caricamento' | 'dopo scroll' | 'dopo apertura preferenze'>; afterReject: (typeof AFTER)[number] }>();
    for (const s of ss) {
      for (const c of s.cookies) {
        const k = `${c.name}|${c.domain}`;
        const cur = cookies.get(k) ?? { c, scen: new Set<string>(), pre: new Set<'al caricamento' | 'dopo scroll' | 'dopo apertura preferenze'>(), afterReject: '' as (typeof AFTER)[number] };
        cur.scen.add(observedScenario(s));
        if (c.phase === 'prima') cur.pre.add(c.stage === 'caricamento' ? 'al caricamento' : c.stage === 'preferenze' ? 'dopo apertura preferenze' : 'dopo scroll');
        if (s.scenario === 'rifiuta' && s.interaction.outcome === 'eseguito') {
          const v = c.phase === 'dopo' ? 'sì' : c.renewals?.some((x) => x.stage === 'scelta') ? 'rinnovato' : c.presentAfterChoice ? 'ancora presente' : '';
          if (AFTER.indexOf(v) > AFTER.indexOf(cur.afterReject)) cur.afterReject = v;
        }
        cookies.set(k, cur);
      }
    }
    appInv.push(`<h3>${esc(site)} — cookie (${cookies.size})</h3><table><tr><th>Nome</th><th>Dominio</th><th>Parte</th><th>Scadenza</th><th>Categoria (fonte)</th><th>Dichiarato</th><th>${beforeCol}</th><th>Dopo rifiuto</th><th>Scenari</th></tr>
${[...cookies.values()]
  .sort((a, b) => a.c.name.localeCompare(b.c.name))
  .map(({ c, scen, pre, afterReject }) => {
    const d = declaredStatus.get(`${site}|${c.name}|${c.domain.replace(/^\./, '')}`);
    return `<tr><td>${esc(c.name)}</td><td>${esc(c.domain)}</td><td>${esc(c.party)}</td><td>${esc(c.expires ? c.expires.slice(0, 10) : 'sessione')}</td><td>${esc(CATEGORY_LABEL[c.classification.category])}${c.classification.platform ? ` (${esc(c.classification.platform)})` : ''}<br><span class="muted">${esc(c.classification.source)}</span></td><td>${d ? `${esc(d.status)}${d.declaredCategories.length ? `<br><span class="muted">${esc(d.declaredCategories.join(', '))}</span>` : ''}` : '—'}</td><td>${esc(pre.has('al caricamento') ? 'al caricamento' : [...pre].sort().reverse().join(' o '))}</td><td>${esc(rejected ? afterReject || 'no' : 'n/a')}</td><td>${esc([...scen].join(', '))}</td></tr>`;
  })
  .join('')}</table>${naNote}`);

    // Strumenti di tracciamento ospitati sul dominio del sito (es. Matomo): non sono terze parti ma raccolgono dati
    const own = groupBy(
      ss.flatMap((s) => s.requests.filter((q) => q.party === 'prima' && q.tracker && NON_TECHNICAL.has(q.tracker.category)).map((q) => ({ s, q }))),
      (x) => `${x.q.host}${(() => { try { return new URL(x.q.url).pathname; } catch { return ''; } })()}`,
    );
    if (own.size) {
      appInv.push(`<h3>${esc(site)} — strumenti di tracciamento sul dominio del sito (${own.size})</h3><p class="muted">Gli invii di dati (raccolta) e gli script dello strumento sono righe distinte: solo i primi sono raccolte.</p><table><tr><th>Indirizzo</th><th>Tipo</th><th>Fornitore</th><th>Categoria</th><th>Cookie</th><th>Richieste</th><th>${beforeCol} (caricamento / dopo scroll${withPrefs ? ' / dopo apertura preferenze' : ''})</th><th>Dopo rifiuto</th></tr>
${[...own]
  .sort((a, b) => a[0].localeCompare(b[0]))
  .map(([h, list]) => {
    const t = list[0].q.tracker!;
    const kind = list.some((x) => requestEvidenceLevel([x.q]) === 'raccolta') ? 'raccolta di dati' : 'script o risorsa';
    // stato dei cookie dello strumento (solo Matomo/Piwik è determinabile dai fatti osservati)
    const ck = isMatomo(t.company) ? COOKIE_STATE_LABEL[matomoCookieMode(ss).state] : COOKIE_STATE_LABEL['non-determinabile'];
    return `<tr><td>${esc(h)}</td><td>${kind}</td><td>${esc(t.company)}</td><td>${esc(CATEGORY_LABEL[t.category])}</td><td>${esc(ck)}</td><td>${list.length}</td><td>${preCounts(list.map((x) => x.q))}</td><td>${rejected ? list.filter((x) => x.s.scenario === 'rifiuta' && x.q.phase === 'dopo').length : 'n/a'}</td></tr>`;
  })
  .join('')}</table>${naNote}`);
    }
    const third = groupBy(
      ss.flatMap((s) => s.requests.filter((q) => q.party === 'terza').map((q) => ({ s, q }))),
      (x) => x.q.host,
    );
    appInv.push(`<h3>${esc(site)} — terze parti contattate (${third.size})</h3><table><tr><th>Host</th><th>Fornitore</th><th>Categoria</th><th>Richieste</th><th>${beforeCol} (caricamento / dopo scroll${withPrefs ? ' / dopo apertura preferenze' : ''})</th><th>Dopo rifiuto</th></tr>
${[...third]
  .sort((a, b) => Number(NON_TECHNICAL.has(b[1][0].q.tracker?.category ?? 'sconosciuta')) - Number(NON_TECHNICAL.has(a[1][0].q.tracker?.category ?? 'sconosciuta')) || a[0].localeCompare(b[0]))
  .map(([h, list]) => {
    const t = list[0].q.tracker;
    // fornitore caricato da un contenuto incorporato che lo riunisce (es. "Sentry, caricato da Spotify (contenuto incorporato)")
    const by = list.find((x) => x.q.embedGroup && x.q.embed && x.q.embed !== t?.company)?.q.embed;
    return `<tr><td>${esc(h)}</td><td>${esc(t?.company ?? '—')}${by ? `<br><span class="muted">caricato da ${esc(by)}</span>` : ''}</td><td>${esc(t ? CATEGORY_LABEL[t.category] : 'non classificata')}</td><td>${list.length}</td><td>${preCounts(list.map((x) => x.q))}</td><td>${rejected ? list.filter((x) => x.s.scenario === 'rifiuta' && x.q.phase === 'dopo').length : 'n/a'}</td></tr>`;
  })
  .join('')}</table>${naNote}`);
  }

  // 5. Limiti: generali e di questa rilevazione (cosa non è stato visto e perché)
  const notSeen: string[] = [];
  if (allUnreachable.length) notSeen.push(`Nessun dato per ${allUnreachable.join(', ')}: le pagine non si sono caricate.`);
  if (blockedSites.length) notSeen.push(`Su ${blockedSites.join(', ')} alcune sessioni sono state intercettate da un sistema anti-bot e non sono state usate.`);
  for (const d of r.declared.filter((x) => !x.source)) {
    notSeen.push(
      d.textual
        ? `${host(d.site)}: elenco dichiarato solo testuale (${d.textual.url}): confronto per fornitore citato, non per nome di cookie.`
        : `${host(d.site)}: elenco dichiarato non disponibile, confronto con i dichiarati non eseguito.`,
    );
  }
  const validAll = sessions.filter((s) => !s.blocked && !s.unreachable);
  const noBannerLim = noBannerSites(validAll);
  for (const site of sites) {
    const ss = sessions.filter((s) => s.site === site);
    // Senza banner: gli scenari con scelta non sono stati eseguiti (saltati, o eseguiti senza poter scegliere nelle
    // rilevazioni precedenti): lo si dice una volta sola, non scenario per scenario
    const skipped = r.discovery.find((d) => d.site === site)?.skippedChoice;
    const degenerate = ss.filter((s) => s.scenario !== 'nessuna-azione' && !s.manual && !s.replay && !s.unreachable && !s.blocked && s.interaction.outcome !== 'eseguito');
    if (skipped || (noBannerLim.has(site) && degenerate.length)) {
      const n = skipped?.sessions ?? validAll.filter((s) => s.site === site).length;
      const which = skipped?.scenarios ?? [...new Set(degenerate.map((s) => s.scenario))];
      notSeen.push(`${host(site)}: scenari con scelta non eseguiti: nessun banner rilevato in ${nWords(n, 'sessione', 'sessioni')} (${which.join(', ')}).${skipped?.ids?.length ? ` I numeri di sessione ${idRanges(skipped.ids)} erano riservati a questi scenari e non sono usati.` : ''}`);
    }
    const notDone = (sc: string) => ss.filter((s) => s.scenario === sc && !s.manual && !s.replay && s.interaction.outcome !== 'eseguito' && !s.unreachable && !s.blocked);
    for (const sc of ['rifiuta', 'accetta', 'personalizza', 'chiudi'] as const) {
      const list = notDone(sc);
      if (!list.length || noBannerLim.has(site)) continue;
      if (sc === 'personalizza' && list.every((x) => NO_STATS_CATEGORY.test(x.interaction.detail))) {
        notSeen.push(`${host(site)}: scenario "personalizza" non applicabile: il gestore non ha una categoria statistica separata e rifiutabile (è un fatto della struttura del banner, descritto nella scheda dedicata).`);
      } else if (sc === 'chiudi' && list.every((x) => x.interaction.outcome === 'non-trovato')) {
        // la X che coincide con il comando di rifiuto (es. "Continua senza accettare") non è uno scenario a parte
        const ba = ss.find((x) => x.bannerAnalysis)?.bannerAnalysis;
        const fl = ba ? firstLayerOf(ba, ss, site) : undefined;
        const sameAsReject = fl?.close.find((c) => fl.reject.includes(c));
        notSeen.push(
          sameAsReject
            ? `${host(site)}: scenario "chiudi" non eseguito a parte: la chiusura del banner coincide con il comando di rifiuto ("${sameAsReject}"), già osservato nello scenario "rifiuta".`
            : `${host(site)}: scenario "chiudi" non applicabile: il banner non ha una X di chiusura.`,
        );
      } else {
        notSeen.push(`${host(site)}: scenario "${sc}" non eseguito in ${list.length} ${list.length === 1 ? 'sessione' : 'sessioni'} (${list[0].interaction.detail.replace(/\s+/g, ' ').slice(0, 160)}).`);
      }
    }
    // una riga per sito, con le sessioni in cui si è vista l'anomalia (con le ripetizioni sarebbe ripetuta identica)
    for (const [msg, list] of groupBy(ss.filter((x) => x.bannerAnalysis && categoriesUnreliable(x.bannerAnalysis)), (x) => categoriesUnreliable(x.bannerAnalysis!)!)) {
      notSeen.push(`${host(site)}: ${msg} (${list.length === 1 ? 'sessione' : 'sessioni'} ${list.map((x) => x.id).join(', ')}).`);
    }
    const rev = ss.filter((s) => s.scenario === 'revoca' && s.revocation && s.revocation.outcome !== 'eseguita');
    if (rev.length && !noBannerLim.has(site)) notSeen.push(`${host(site)}: revoca non eseguita in ${rev.length} ${rev.length === 1 ? 'sessione' : 'sessioni'}: il comportamento dopo la revoca non è descritto.`);
    for (const s of ss.filter((x) => x.manual && !x.attributedFrom && manualIncomplete(x.manual))) notSeen.push(`${host(site)}: navigazione manuale ${s.id} probabilmente incompleta.`);
    for (const s of ss.filter((x) => x.truncated)) notSeen.push(`${host(site)}: sessione ${s.id} (${s.scenario}) fermata dal tetto di durata durante: ${s.truncated}. Ciò che viene dopo quel passo non è stato osservato: l'assenza di un fatto in questa sessione non prova che non avvenga.`);
    for (const s of ss.filter((x) => x.replay?.stoppedAt)) notSeen.push(`${host(site)}: percorso registrato interrotto in ${s.id} (${s.replay!.stoppedAt}).`);
  }
  const errBy = new Map<string, string[]>();
  for (const n of r.attributionNotes ?? []) errBy.set(n, []);
  // coerenza del momento: più raccolte "al caricamento" che pagine visitate per uno strumento di pageview
  for (const n of pageviewCoherence(sessions)) errBy.set(n, []);
  for (const s of sessions) for (const e of new Set(s.errors)) errBy.set(e, [...(errBy.get(e) ?? []), s.id]);
  const errors = [...errBy].map(([e, ids]) => (!ids.length ? e : ids.length === 1 ? `${ids[0]}: ${e}` : `${e} — in ${ids.length} sessioni (${ids.slice(0, 3).join(', ')}${ids.length > 3 ? ', …' : ''})`));
  appLim.push(`<a id="app-limiti" class="anchor"></a><h2>Appendice 3 — Limiti e anomalie</h2>
<h3>Limiti del metodo</h3><ul>${[...LIMITS, ...config.report.noteLimiti].map((l) => `<li>${esc(l)}</li>`).join('')}</ul>
<h3>Cosa non è stato osservato in questa rilevazione</h3>${notSeen.length ? `<ul>${[...new Set(notSeen)].map((l) => `<li>${esc(l)}</li>`).join('')}</ul>` : '<p>Tutti gli scenari previsti sono stati eseguiti su tutti i siti.</p>'}
${errors.length ? `<h3>Anomalie durante l'esecuzione</h3><ul>${errors.map((e) => `<li>${esc(e)}</li>`).join('')}</ul>` : ''}
${r.controlli ? `<h3>Controlli di coerenza alla generazione</h3><p>Alla generazione il rapporto controlla sé stesso: i numeri nel testo contro gli elenchi, il banner contro gli scenari eseguiti, scenario e ripetibilità di ogni fatto principale, l'esistenza di ogni scheda citata e di ogni prova citata (con impronta), l'assenza di parole di giudizio o di consiglio. Verifiche eseguite: ${r.controlli.eseguiti}; ${r.controlli.errori.length ? `non riuscite: ${r.controlli.errori.length}` : 'tutte riuscite'}${r.controlli.avvisi.length ? `; avvisi sul tono: ${r.controlli.avvisi.length}` : ''}.</p>${r.controlli.errori.length ? `<ul>${r.controlli.errori.map((e) => `<li><strong>${esc(e.id)}</strong>: ${esc(e.messaggio)}</li>`).join('')}</ul>` : ''}${r.controlli.avvisi.length ? `<ul>${r.controlli.avvisi.map((e) => `<li>${esc(e.messaggio)}</li>`).join('')}</ul>` : ''}` : ''}`);

  // 6. Allegati: l'elenco delle impronte di ogni file sta in manifest.json (e l'impronta del manifest in
  // manifest.json.sha256): nel rapporto basta il riepilogo, per non occupare decine di pagine.
  const kinds = groupBy(r.files, (f) => (/\.har(\.gz)?$/.test(f.path) ? 'registrazioni del traffico (HAR)' : f.path.endsWith('.png') ? 'screenshot' : f.path.endsWith('.json') ? 'estratti delle richieste (JSON)' : 'altri file'));
  const mb = (n: number) => `${(n / 1048576).toLocaleString('it-IT', { maximumFractionDigits: 1 })} MB`;
  appAll.push(`<a id="app-allegati" class="anchor"></a><h2>Appendice 4 — Integrità e allegati</h2>
<p>Le prove sono nella cartella <code>evidenze/</code>; quelle citate nei rilievi sono copiate in <code>evidenze/rilievi/</code> con il numero del rilievo nel nome. L'impronta SHA-256 di <strong>ogni file</strong> della cartella della rilevazione (compresi i rapporti HTML e PDF, i CSV e la configurazione usata) è in <code>manifest.json</code>; l'impronta di <code>manifest.json</code> è nel file <code>manifest.json.sha256</code>. Per verificare l'integrità si ricalcola l'impronta del manifest e la si confronta, poi quella dei singoli file.</p>
${r.improntaProve ? `<p><strong>Impronta delle prove</strong>${r.idRilevazione ? ` (rilevazione <code>${esc(r.idRilevazione)}</code>)` : ''}: <code>${esc(r.improntaProve.sha256)}</code>, calcolata su ${r.improntaProve.files} file. È l'impronta stampata sulla copertina del PDF. Il PDF non può riportare l'impronta del manifest, perché il manifest contiene l'impronta del PDF stesso; riporta invece questa, che copre i dati e le prove ma non i rapporti. Si trova anche in <code>manifest.json</code> (campo <code>improntaProve</code>, con la regola di calcolo: ${esc(FINGERPRINT_RULE)}).</p>` : ''}
<table><tr><th>Tipo di evidenza</th><th>File</th><th>Dimensione</th></tr>${[...kinds].map(([k, fs]) => `<tr><td>${esc(k)}</td><td>${fs.length}</td><td>${mb(fs.reduce((a, f) => a + f.bytes, 0))}</td></tr>`).join('')}</table>
<p>Dati grezzi: <code>cookie.csv</code>, <code>storage.csv</code>, <code>richieste.csv</code>, <code>sessioni.csv</code>, <code>rilievi.csv</code>, <code>confronto-dichiarati.csv</code>, <code>dati.json</code>.</p>
<h3>Ripetibilità e confronto nel tempo</h3>
<p>Per ripetere la rilevazione si usano la stessa configurazione (${r.configFile ? `<code>${esc(r.configFile)}</code>, ` : ''}contenuto in <code>manifest.json</code>) e la stessa versione dello strumento (Scookie ${esc(r.toolVersion)}${r.toolCommit ? `, codice <code>${esc(r.toolCommit)}</code>` : ''}). Per il confronto con una rilevazione precedente lo strumento produce un documento separato che abbina i rilievi per regola, oggetto (cookie, fornitore, categoria) e dominio, e indica quelli non più osservati, nuovi e ancora presenti, con le eventuali differenze di versione e configurazione tra le due rilevazioni.</p>`);
  // le tabelle dell'inventario si possono ordinare (solo nella versione interattiva, che porta lo script)
  const sortable = (xs: string[]) => xs.map((x) => x.replace(/<table>/g, '<table class="sortable">'));
  return clientText([...head, ...partA, ...partB, ...sortable(appInv), ...appMethod, ...appLim, ...appAll, r.interactive ? `<script>${INTERACTIVE_JS}</script>` : '', '</body></html>'].join('\n'));
}

/**
 * Riga "Dati di prova" dell'appendice Metodo. I valori digitati dall'operatore e non dichiarati in configurazione non
 * compaiono, né in chiaro né in parte: anche mascherati (iniziali e finali) sarebbero riconoscibili. Si dice solo che
 * nei rilievi sono sostituiti da un segnaposto, senza qualificarli.
 */
export function dataDiProvaCell(declared: TestEntry[], typed: TestEntry[], defaultIdentity: boolean, reveal: boolean): string {
  const parts: string[] = [];
  if (declared.length)
    parts.push(
      `${defaultIdentity ? "Identità fittizia predefinita dello strumento, proposta all'operatore per le navigazioni manuali" : 'Dichiarati nella configurazione, fittizi o concordati con il committente'}: ${declared.map((t) => `${esc(t.etichetta || t.tipo)} <code>${esc(t.valore)}</code>`).join('; ')}.`,
    );
  if (typed.length && reveal) parts.push(`Inseriti nei moduli durante le navigazioni manuali: ${typed.map((t) => `${esc(t.etichetta || t.tipo)} <code>${esc(t.valore)}</code>`).join('; ')}.`);
  else if (typed.length) parts.push('Altri valori inseriti nei moduli durante le navigazioni manuali non sono riportati: nei rilievi compaiono come segnaposto (es. «[targa digitato]»). Nei file grezzi di questa rilevazione (HAR, dati.json, raccolta.json) restano in chiaro; nella copia consegnata al committente sono tolti.');
  parts.push(`Questi valori, e il codice fiscale che il sito ne calcola, sono riconosciuti in ogni forma; gli altri valori che somigliano a dati personali sono mascherati.`);
  return parts.join(' ');
}

/** Numeri di sessione compatti per il rapporto: S106, S107, S108 → "S106–S108". */
export function idRanges(ids: string[]): string {
  const ns = [...new Set(ids.map((id) => Number(/^S(\d+)/.exec(id)?.[1])).filter((n) => Number.isFinite(n)))].sort((a, b) => a - b);
  const pad = (n: number) => `S${String(n).padStart(3, '0')}`;
  const out: string[] = [];
  for (let i = 0; i < ns.length; i++) {
    let j = i;
    while (j + 1 < ns.length && ns[j + 1] === ns[j] + 1) j++;
    out.push(j > i ? `${pad(ns[i])}–${pad(ns[j])}` : pad(ns[i]));
    i = j;
  }
  return out.join(', ');
}
