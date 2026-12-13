import { executedScenario, LEVEL_RANK, repeatsFor, RULE_MOMENT, type EvidenceLevel } from '../rules/helpers.js';
import type { ComparisonRow, DeclaredSet, Finding, SessionResult } from '../types.js';
import { visitCount } from '../types.js';
import { firstLayerOf } from './banner-layer.js';
import { INTERNAL_TERMS } from './client-text.js';
import { itemPhrase, solidityItems, type MatrixCell, type MatrixRow, type Quadro, type SolidityItem } from './quadro.js';
import { companyKey, vendorKey } from './summary.js';

/**
 * Controlli di coerenza del rapporto, eseguiti a ogni generazione (run, rigenera, revisione).
 * - errore: il rapporto dice cose che si contraddicono o rimanda a ciò che non c'è (numero che non torna con l'elenco,
 *   rimando a una scheda inesistente, prova citata ma non tra i file con impronta, banner contro scenari). Compare in
 *   cima al rapporto, nel log e in manifest.json.
 * - avviso: parole di giudizio o di consiglio nei testi generati. Compare nell'appendice 3.
 * Non cambiano il contenuto del rapporto e non fermano la generazione: la rilevazione è già fatta e le prove sono raccolte.
 */
export interface Check {
  id: string;
  livello: 'errore' | 'avviso';
  messaggio: string;
}
export interface ControlliResult {
  /** Verifiche singole eseguite (un numero, un rimando, un file…). */
  eseguiti: number;
  errori: Check[];
  avvisi: Check[];
}

export interface ControlliInput {
  findings: Finding[];
  /** Rilievi usciti dal corpo del rapporto dopo la revisione (restano nell'elenco dei rilievi esclusi). */
  excluded?: Finding[];
  quadro: Quadro;
  sessions: SessionResult[];
  /** File con impronta (evidenze) tra cui devono stare tutte le prove citate. */
  files: { path: string }[];
  /** HTML del rapporto (report.html o report-rivisto.html). */
  html: string;
  /** Elenchi dichiarati e confronto con l'osservato (per i conteggi dei dichiarati). */
  declared?: DeclaredSet[];
  comparison?: ComparisonRow[];
}

const host = (s: string) => {
  try {
    return new URL(s).hostname;
  } catch {
    return s;
  }
};

export function visibleText(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&(?:#39|apos);/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ');
}

const flat = (fs: Finding[]) => fs.flatMap((f) => [f, ...(f.parts ?? [])]);

// --- tono ---------------------------------------------------------------------------------------------------------

/** Parole di giudizio (conformità, illiceità, gravità) e di consiglio (cosa fare) che il rapporto non deve usare. */
//
// Confini di parola validi anche per le lettere accentate: \b di JavaScript conosce solo [A-Za-z0-9_], quindi
// «è necessario» e «conformità» non venivano mai trovate. B = inizio di parola, E = fine di parola, L = lettera.
const B = String.raw`(?<![\p{L}\p{N}_])`;
const E = String.raw`(?![\p{L}\p{N}_])`;
const L = String.raw`[\p{L}\p{N}_]`;
const re = (source: string) => new RegExp(source, 'iu');
const TONE: [RegExp, string][] = [
  [re(`${B}non\\s+conform${L}*`), 'giudizio di conformità'],
  [re(`${B}(?:violazion${L}*|violan${L}*|violat${L}*|illecit${L}*|illegittim${L}*|inadempien${L}*|sanzion${L}*|colpa${L}*|negligen${L}*|scorrett${L}*|irregolar${L}*|inaccettabil${L}*)${E}`), 'giudizio'],
  [re(`${B}(?:grave|gravi|gravissim${L}*|rischios${L}*)${E}`), 'giudizio di gravità'],
  [
    re(`${B}(?:si\\s+raccomanda|raccomandiamo|si\\s+consiglia|consigliamo|suggeriamo|si\\s+suggerisce|è\\s+necessario|è\\s+opportuno|sarebbe\\s+opportuno|occorre|bisogna|si\\s+deve|si\\s+dovrebbe|andrebbe|dovrebbe${L}*|deve\\s+potersi|devono)${E}`),
    'consiglio o prescrizione',
  ],
  // "conformità" ammessa solo nelle negazioni dichiarative ("non una valutazione di conformità", "né valutazioni di conformità")
  // (nella negazione le parole intermedie sono solo [A-Za-z0-9_], come prima: «non è conforme» resta un giudizio)
  [re(`(?<!(?:non|né)\\s(?:\\w+\\s){0,4})${B}(?:conforme|conformità)${E}`), 'giudizio di conformità'],
];

/** Frasi di tono che spiegano la natura del documento (negano il giudizio): non sono giudizi. */
const DISCLAIMER = /(?:non\s+(?:contiene|è|valuta|indica|esprime)[^.]*?(?:conformità|correttiv\w+|correzion\w+|giudizi\w*))|(?:né\s+indicazioni\s+correttive)/gi;

/** Citazioni testuali del sito tra «» o tra virgolette tipografiche: sono parole del sito, non del rapporto. */
const QUOTE = /«[^»]*»|“[^”]*”/g;

const norm = (t: string) => t.replace(/\s+/g, ' ');

/**
 * Testi del sito riportati nel rapporto (es. la descrizione di una categoria nel centro preferenze), da ignorare anche
 * quando non sono tra «»: dove il testo del rapporto riprende l'inizio di un testo del sito (almeno 40 caratteri), si
 * toglie tutta la parte in comune, anche se il rapporto l'ha accorciata.
 */
function withoutSiteTexts(text: string, siteTexts: string[]): string {
  let out = text;
  for (const site of [...new Set(siteTexts.map((x) => norm(x).trim()).filter((x) => x.length >= 40))]) {
    const head = site.slice(0, 40);
    for (let at = out.indexOf(head); at >= 0; at = out.indexOf(head, at + 1)) {
      let n = 40;
      while (n < site.length && at + n < out.length && out[at + n] === site[n]) n++;
      out = `${out.slice(0, at)} ${out.slice(at + n)}`;
    }
  }
  return out;
}

export function lintTone(text: string, siteTexts: string[] = []): { frase: string; motivo: string }[] {
  const clean = withoutSiteTexts(norm(text), siteTexts).replace(QUOTE, ' ').replace(DISCLAIMER, ' ');
  const out: { frase: string; motivo: string }[] = [];
  for (const [re, motivo] of TONE) {
    const m = re.exec(clean);
    if (m) out.push({ frase: clean.slice(Math.max(0, m.index - 60), m.index + m[0].length + 60).trim(), motivo });
  }
  return out;
}

// --- conteggi nel testo -------------------------------------------------------------------------------------------

/** Regole il cui testo riporta un numero di elementi e, accanto, l'elenco degli elementi: i due devono coincidere. */
const COUNT_RULES = new Set(['elementi-non-dichiarati', 'elementi-non-classificati']);

interface Segment {
  site: string | null;
  n: number;
  breakdown: number[] | null;
}

/** Un segmento per sito nel testo: "www.x.it: 5 elementi … (1 cookie, 3 chiavi, …)" / "… : 3 tecnici, 1 non classificato". */
function segmentsOf(description: string): Segment[] {
  const parts = description.split(/(?<=\.)\s+(?=[a-z0-9][a-z0-9.-]*\.[a-z]{2,}: )/);
  const out: Segment[] = [];
  for (const p of parts) {
    const site = /^([a-z0-9][a-z0-9.-]*\.[a-z]{2,}): /.exec(p)?.[1] ?? null;
    const n = /(\d+)\s+element[oi]/.exec(p);
    if (!n) continue;
    let breakdown: number[] | null = null;
    const paren = /\(([^)]*\d[^)]*)\)/.exec(p.slice(n.index));
    const tail = /\):\s*([^.]*)\./.exec(p)?.[1];
    const src = tail && /\d/.test(tail) ? tail : paren?.[1];
    if (src) {
      const nums = src
        .split(/,\s*/)
        .filter((x) => !/^di cui/i.test(x.trim()))
        .map((x) => /^\s*(\d+)\s/.exec(x)?.[1])
        .filter((x): x is string => !!x)
        .map(Number);
      if (nums.length) breakdown = nums;
    }
    out.push({ site, n: Number(n[1]), breakdown });
  }
  return out;
}

/** Elementi elencati nei dettagli, per sito: le righe rientrate sotto "— sito:". */
function listedBySite(details: string[]): Map<string | null, number> {
  const m = new Map<string | null, number>();
  let cur: string | null = null;
  for (const d of details) {
    const head = /^— (.+):$/.exec(d);
    if (head) {
      cur = head[1];
      m.set(cur, m.get(cur) ?? 0);
    } else if (/^\s+\S/.test(d) || cur === null) m.set(cur, (m.get(cur) ?? 0) + 1);
  }
  return m;
}

// --- controlli ----------------------------------------------------------------------------------------------------

export function runChecks(i: ControlliInput): ControlliResult {
  const errori: Check[] = [];
  const avvisi: Check[] = [];
  let eseguiti = 0;
  const err = (id: string, messaggio: string) => errori.push({ id, livello: 'errore', messaggio });
  const text = visibleText(i.html);
  const all = flat(i.findings);

  // 1. I numeri nel testo coincidono con gli elenchi
  for (const f of all.filter((x) => COUNT_RULES.has(x.ruleId))) {
    const segs = segmentsOf(f.description);
    const listed = listedBySite(f.details);
    for (const s of segs) {
      eseguiti++;
      const key = s.site ?? (segs.length === 1 && listed.size === 1 ? [...listed.keys()][0] : s.site);
      const l = listed.get(key);
      if (l !== undefined && l !== s.n) err('conteggi', `${f.id}${s.site ? ` (${s.site})` : ''}: il testo dice ${s.n} elementi, l'elenco ne riporta ${l}.`);
      if (s.breakdown) {
        eseguiti++;
        const sum = s.breakdown.reduce((a, b) => a + b, 0);
        if (sum !== s.n) err('conteggi', `${f.id}${s.site ? ` (${s.site})` : ''}: il testo dice ${s.n} elementi ma la ripartizione ne somma ${sum}.`);
      }
    }
  }
  // visite: una navigazione divisa tra due siti conta una volta, come nel rapporto
  const validCount = visitCount(i.sessions.filter((s) => !s.blocked && !s.unreachable));
  const sv = /Sessioni valide: (\d+)/.exec(text);
  if (sv) {
    eseguiti++;
    if (Number(sv[1]) !== validCount) err('conteggi', `La Parte A dice ${sv[1]} sessioni valide, i dati ne hanno ${validCount}.`);
  }
  // la Parte A è completa: nessuna discrepanza e nessuna azienda della Mappa rimandata altrove
  eseguiti++;
  const cut = /Altri \d+ elementi con discrepanza|Altre \d+ aziende con sola presenza/.exec(text);
  if (cut) err('conteggi', `Parte A: «${cut[0]}» — la Parte A deve elencare tutto, non rimandare all'appendice.`);
  // schede nel corpo del rapporto = rilievi (meno gli esclusi dalla revisione)
  eseguiti++;
  const cards = (i.html.match(/<div class="card /g) ?? []).length;
  if (cards !== i.findings.length) err('conteggi', `Il rapporto ha ${cards} schede, i rilievi sono ${i.findings.length}.`);
  const kpi = /<div class="kpi"><b>(\d+)<\/b><span>rilievi<\/span>/.exec(i.html);
  if (kpi) {
    eseguiti++;
    if (Number(kpi[1]) !== i.findings.length) err('conteggi', `"In breve" dice ${kpi[1]} rilievi, le schede sono ${i.findings.length}.`);
  }

  // 2. Banner e scenari: nessuna contraddizione
  const valid = i.sessions.filter((s) => !s.blocked && !s.unreachable);
  for (const row of i.quadro.scenari) {
    for (const c of row.sites) {
      eseguiti++;
      const done = valid.filter((s) => host(s.site) === c.site && s.scenario === row.scenario && executedScenario(s) && (row.scenario !== 'revoca' || s.revocation?.outcome === 'eseguita')).length;
      if (c.state === 'eseguito' && !done) err('scenari', `Scenario "${row.label}" su ${c.site} dichiarato eseguito ma nessuna sessione lo ha eseguito.`);
      if (c.state !== 'eseguito' && done) err('scenari', `Scenario "${row.label}" su ${c.site} dichiarato "${c.state}" ma ${done} sessioni lo hanno eseguito.`);
      if (c.state === 'eseguito' && c.sessions !== done) err('scenari', `Scenario "${row.label}" su ${c.site}: la tabella dice ${c.sessions} sessioni, i dati ${done}.`);
    }
  }
  const structure = all.filter((f) => f.ruleId === 'struttura-banner');
  for (const site of [...new Set(valid.map((s) => s.site))]) {
    const ba = valid.find((s) => s.site === site && s.bannerAnalysis)?.bannerAnalysis;
    if (!ba) continue;
    const fl = firstLayerOf(ba, valid, site);
    const texts = structure.filter((f) => (f.sites?.length ? f.sites : [f.site]).includes(site)).map((f) => f.description);
    const did = (sc: string, layer?: string) => valid.some((s) => s.site === site && s.scenario === sc && s.interaction.outcome === 'eseguito' && (!layer || s.interaction.layer === layer));
    const claims: [string, boolean, RegExp, string][] = [
      ['rifiuto', did('rifiuta', 'primo-livello'), /rifiuto nessuno/, 'rifiuto'],
      ['accettazione', did('accetta', 'primo-livello'), /accettazione nessuno/, 'accettazione'],
      ['chiusura', did('chiudi', 'chiusura-x'), /chiusura \(X\) assente/, 'chiusura (X)'],
    ];
    for (const [, executed, absent, label] of claims) {
      eseguiti++;
      // il comando è stato usato al primo livello da uno scenario ma la scheda lo scrive assente (un rifiuto eseguito solo
      // nelle preferenze non contraddice "rifiuto nessuno" al primo livello)
      if (executed && texts.some((t) => absent.test(t))) err('banner', `${site}: la scheda "Struttura del banner" dà ${label} per assente al primo livello, ma uno scenario lo ha eseguito.`);
    }
  }

  // 3. Ogni riga della sintesi ha scenario e ripetibilità
  for (const f of i.quadro.fatti) {
    eseguiti++;
    if (!/(prima|dopo|all'arrivo|assenza di banner|con il consenso|confronto tra tutte le sessioni|tentativo di revoca)/i.test(f.what)) err('sintesi', `Fatto ${f.n} ("${f.title}"): il testo non dice in quale momento avviene.`);
    if (!/(osservato in|sessione manuale|ripetizion|una sola sessione|sessione automatica|non determinata|\b\d+\/\d+\b)/i.test(f.solidity)) err('sintesi', `Fatto ${f.n} ("${f.title}"): la solidità non dice la ripetibilità.`);
    if (!f.findings.length) err('sintesi', `Fatto ${f.n}: nessuna scheda collegata.`);
    // il momento nominato nel titolo deve essere anche in "Cosa succede": titolo e testo non possono dire momenti diversi
    for (const m of f.title.toLowerCase().match(/prima della scelta|dopo il rifiuto|dopo la revoca|dopo la chiusura/g) ?? []) {
      eseguiti++;
      if (!f.what.toLowerCase().includes(m) && !(m === 'prima della scelta' && /all'arrivo/i.test(f.what))) err('sintesi', `Fatto ${f.n} ("${f.title}"): il titolo dice "${m}" ma il testo dice "${f.what}".`);
    }
  }

  // 4. Ogni rilievo citato esiste (nei collegamenti e nel testo)
  const ids = new Set(i.findings.map((f) => f.id));
  const excluded = new Set((i.excluded ?? []).map((f) => f.id));
  const elementIds = new Set([...i.html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));
  for (const m of new Set([...i.html.matchAll(/href="#([^"]+)"/g)].map((x) => x[1]))) {
    eseguiti++;
    if (!elementIds.has(m)) err('rimandi', `Collegamento a #${m}, che nel rapporto non esiste.`);
  }
  for (const id of new Set(text.match(/\bR-\d{3}\b/g) ?? [])) {
    eseguiti++;
    if (!ids.has(id) && !excluded.has(id)) err('rimandi', `Il testo cita ${id}, che non è una scheda del rapporto.`);
    else if (!ids.has(id)) err('rimandi', `Il testo cita ${id}, escluso dopo la revisione manuale: il rimando non porta a una scheda.`);
  }

  // 5. Ogni prova citata esiste ed è tra i file con impronta
  const have = new Set(i.files.map((f) => f.path));
  const known = (p: string) => have.has(p) || have.has(`${p}.gz`);
  const cited = new Set<string>(all.flatMap((f) => f.evidence.map((e) => e.file)));
  for (const m of i.html.matchAll(/evidenze\/[^\s"'<>()&]*\.[a-z0-9]{2,4}/g)) cited.add(m[0].replace(/[.,;:]+$/, '').replace(/&amp;/g, '&').replace(/&#39;/g, "'"));
  for (const p of cited) {
    eseguiti++;
    if (!known(p)) err('prove', `Prova citata ma non tra i file con impronta: ${p}`);
  }

  // 7. Elenco dichiarato: le voci non osservate non superano le voci dell'elenco (voci doppie, colonne lette male)
  for (const d of i.declared ?? []) {
    if (!d.items.length) continue;
    eseguiti++;
    const keys = new Set(d.items.map((it) => `${it.kind}|${it.name}|${it.domain ?? ''}|${it.declaredCategory}`));
    const notSeen = (i.comparison ?? []).filter((r) => r.site === d.site && r.status === 'dichiarato-non-osservato').length;
    if (keys.size !== d.items.length) err('dichiarati', `${host(d.site)}: l'elenco dichiarato (${d.source}) contiene ${d.items.length - keys.size} voci ripetute identiche.`);
    if (notSeen > keys.size) err('dichiarati', `${host(d.site)}: ${notSeen} voci dichiarate non osservate su ${keys.size} voci dell'elenco.`);
    eseguiti++;
    const party = d.items.filter((it) => /^(prima parte|terz[ae] part[ei]|first[- ]party|third[- ]party)$/i.test(it.declaredCategory.trim()));
    if (party.length) err('dichiarati', `${host(d.site)}: ${party.length} voci hanno come categoria "${party[0].declaredCategory}", che indica la parte e non la categoria.`);
  }

  // 8. Le prove di una scheda vengono dalle sessioni dei suoi siti
  // id → siti: i file di una parte attribuita a un altro sito mantengono il nome della sessione di partenza
  const sessionSite = new Map<string, Set<string>>();
  const addSite = (id: string, site: string) => sessionSite.set(id, new Set([...(sessionSite.get(id) ?? []), site]));
  for (const s of i.sessions) {
    addSite(s.id, s.site);
    if (s.attributedFrom) addSite(s.attributedFrom.session, s.site);
  }
  for (const f of all) {
    const sites = new Set(f.sites?.length ? f.sites : [f.site]);
    for (const e of f.evidence) {
      const id = [...sessionSite.keys()].find((k) => e.file.includes(`/${k}.`) || e.file.includes(`/${k}_`) || e.file.includes(`_${k}_`));
      if (!id) continue;
      eseguiti++;
      const from = [...sessionSite.get(id)!];
      if (!from.some((x) => sites.has(x))) err('prove', `${f.id}: la prova ${e.file} viene dalla sessione ${id}, attribuita a ${from.map(host).join(', ')}, che non è un sito della scheda.`);
    }
  }

  // 9. Nessuno scenario non eseguito su un sito è presentato tra gli scenari osservati di quel sito
  const doneOn = new Map<string, Set<string>>();
  for (const s of i.sessions.filter(executedScenario)) doneOn.set(host(s.site), new Set([...(doneOn.get(host(s.site)) ?? []), s.scenario]));
  const doneAnywhere = new Set([...doneOn.values()].flatMap((x) => [...x]));
  for (const f of all) {
    for (const line of f.details) {
      const m = /^\s*(?:Scenari|scenari):\s*([^;(]+)/.exec(line.replace(/^.*? — /, ''));
      if (!m) continue;
      eseguiti++;
      const listed = m[1].split(',').map((x) => x.trim()).filter(Boolean);
      const wrong = listed.filter((x) => !doneAnywhere.has(x) && x !== 'nessuno');
      if (wrong.length) err('scenari', `${f.id}: tra gli scenari osservati compare ${wrong.join(', ')}, mai eseguito.`);
    }
  }

  // 7. Ripetibilità e livello di prova: Mappa, schede e fatti principali dicono la stessa cosa (errori, non avvisi)
  for (const m of repeatabilityChecks(i, all)) {
    eseguiti++;
    if (m) err('ripetibilita', m);
  }

  // 6. Tono: nessun giudizio e nessun consiglio nei testi generati (Parte A, metodo, testi delle regole)
  const a = text.indexOf('Parte A — Il quadro', text.indexOf('Parte A — Il quadro') + 1);
  const b = text.indexOf('Parte B — Schede tecniche', a);
  const sections: [string, string][] = [
    ['Parte A', a >= 0 ? text.slice(a, b > a ? b : undefined) : ''],
    ...all.flatMap((f): [string, string][] => [[f.id, `${f.headline ?? ''}. ${f.description}`]]),
  ];
  // testi del sito riportati nelle schede (descrizioni delle categorie lette nel centro preferenze)
  const siteTexts = (i.declared ?? []).flatMap((d) => d.items.map((x) => x.categoryText ?? '')).filter(Boolean);
  for (const [where, t] of sections) {
    eseguiti++;
    for (const h of lintTone(t, siteTexts)) avvisi.push({ id: 'tono', livello: 'avviso', messaggio: `${where}: ${h.motivo} — «${h.frase}»` });
  }

  // termini interni dello strumento (adattatori, opzioni, comandi) nel testo per il cliente
  eseguiti++;
  const internal = INTERNAL_TERMS.exec(text);
  if (internal) avvisi.push({ id: 'termini-interni', livello: 'avviso', messaggio: `Termine interno dello strumento nel testo del rapporto: «${internal[0]}»` });

  return { eseguiti, errori, avvisi };
}

// --- ripetibilità ---------------------------------------------------------------------------------------------------

const MATRIX_MOMENT: Record<string, string> = { prima: 'prima', rifiuta: 'rifiuta', accetta: 'accetta', revoca: 'revoca' };
const cls = (l: EvidenceLevel | undefined) => (!l ? 'non-osservato' : l === 'risorsa' ? 'risorse' : 'attivo');
const rank = (l: EvidenceLevel | undefined) => (l ? LEVEL_RANK[l] : 0);
const fmt = (x: { seen: number; of: number; manual?: boolean; level?: EvidenceLevel }) => `${x.manual ? 'solo manuale' : `${x.seen}/${x.of}`}${x.level ? ` ${x.level}` : ''}`;
const fmtCell = (c: MatrixCell) => `${c.state}${c.manual ? ' manuale' : ` ${c.seen ?? 0}/${c.of ?? 0}`}${c.manualSeen ? ' solo manuale' : ''}`;

/**
 * Accordo tra una voce (strumento × sito × momento, da una scheda o da un fatto) e la cella della Mappa della sua
 * azienda. La cella riunisce gli strumenti dell'azienda e conta le ripetizioni con dati inviati o identificativi
 * (● ) o con sole risorse (◐): per un'azienda con un solo strumento, allo stesso livello, i numeri coincidono; con più
 * strumenti la cella non può dire meno della voce. Restituisce il disaccordo, o null.
 */
function cellDisagreement(x: { seen: number; of: number; manual?: boolean; level?: EvidenceLevel; auto?: { level: EvidenceLevel; seen: number; of: number } }, row: MatrixRow, cell: MatrixCell): string | null {
  const want = cls(x.level);
  if (cell.state === 'non-verificabile') return `la Mappa dice non verificabile, la scheda ${fmt(x)}`;
  if (rank(cell.level) < rank(x.level)) return `la Mappa dice ${fmtCell(cell)} (livello ${cell.level ?? 'nessuno'}), la scheda ${fmt(x)}`;
  if (cell.state !== want) return null; // la cella è più forte per un altro strumento della stessa azienda
  if (x.manual) {
    if (!cell.manual && !cell.manualSeen && (cell.seen ?? 0) === 0) return `la Mappa dice ${fmtCell(cell)} senza sessione manuale, la scheda ${fmt(x)}`;
    // solo manuale a questo livello, ma attivo anche nelle ripetizioni a un livello più basso (es. identificativo solo
    // nella sessione manuale, dati inviati in 3 su 3): la Mappa conta le ripetizioni, la scheda le dice entrambe
    if (x.auto?.seen && !cell.manual && cell.seen === x.auto.seen && rank(cell.level) >= rank(x.auto.level)) return null;
    if (row.tools.length === 1 && !cell.manual && (cell.seen ?? 0) > 0) return `la Mappa dice ${fmtCell(cell)}, la scheda ${fmt(x)}`;
    return null;
  }
  if (cell.manual) return `la Mappa dice ${fmtCell(cell)}, la scheda ${fmt(x)}`;
  if ((cell.of ?? 0) !== x.of) return `la Mappa dice ${fmtCell(cell)}, la scheda ${fmt(x)}`;
  const exact = row.tools.length === 1 && x.level !== 'identificativo';
  if (exact ? cell.seen !== x.seen : (cell.seen ?? 0) < x.seen) return `la Mappa dice ${fmtCell(cell)}, la scheda ${fmt(x)}`;
  return null;
}

/**
 * Identificativi rimasti nel browser: non sono attività e la Mappa non li mostra; la ripetibilità si confronta con quella
 * calcolata sui dati (cookie e chiavi di storage scritti prima della scelta, ancora presenti e non riscritti).
 */
function residualDisagreement(i: ControlliInput, site: string, x: SolidityItem): string | null {
  const r = repeatsFor(i.sessions, site, (t) => vendorKey(t) === x.tool, x.momentId, { atLeast: 'identificativo', residual: true });
  if (x.manual ? r.manualOnly : r.seen === x.seen && r.of === x.of) return null;
  return `nei dati gli identificativi rimasti sono ${r.manualOnly ? 'solo in una sessione manuale' : `${r.seen}/${r.of}`}, la scheda ${fmt(x)}`;
}

/** Una voce per ogni verifica: il messaggio d'errore, o null se la verifica è riuscita. */
function repeatabilityChecks(i: ControlliInput, all: Finding[]): (string | null)[] {
  const out: (string | null)[] = [];
  const rows = i.quadro.matrice?.rows ?? [];
  const cellOf = (tool: string, momentId: string, site: string) => {
    const m = MATRIX_MOMENT[momentId];
    const row = rows.find((r) => r.vendor === companyKey(tool));
    const cell = m && row ? row.cells[m as keyof MatrixRow['cells']]?.find((c) => c.site === site) : undefined;
    return row && cell ? { row, cell } : null;
  };
  const origin = (h: string) => i.sessions.find((s) => host(s.site) === h)?.site ?? h;
  // a) schede ↔ Mappa: ogni sezione di tracciamento, sito per sito
  // solo le sezioni con la ripetibilità per livello (repeatsFor): i rilievi di rilevazioni generate con versioni
  // precedenti (es. revisione di un rapporto vecchio) non hanno il livello e non si confrontano
  const parts = all.filter((f) => RULE_MOMENT[f.ruleId] && f.subjects?.[0] && f.repeats?.perSite?.length && f.repeats.perSite.every((p) => p.level) && !f.parts?.length);
  for (const p of parts) {
    for (const x of solidityItems([p])) {
      if (x.residual) {
        out.push(residualDisagreement(i, origin(x.site), x) ? `${p.id} (${x.tool}, ${x.moment}, ${x.site}): ${residualDisagreement(i, origin(x.site), x)}.` : null);
        continue;
      }
      const c = cellOf(x.tool, x.momentId, x.site);
      if (!c) continue;
      const d = cellDisagreement(x, c.row, c.cell);
      out.push(d ? `${p.id} (${x.tool}, ${x.moment}, ${x.site}): ${d}.` : null);
      // il testo della sezione rispetta il livello della cella: niente dati inviati o identificativi dove la Mappa dice ◐
      if (c.cell.state === 'risorse' && c.row.tools.length === 1) out.push(/riceve(re)? dati|scriv\w* (un )?identificativ/i.test(p.headline ?? '') ? `${p.id} (${x.tool}, ${x.moment}, ${x.site}): il testo dice «${p.headline}», la Mappa solo risorse scaricate.` : null);
    }
  }
  // b) fatti ↔ schede ↔ Mappa
  for (const fact of i.quadro.fatti ?? []) {
    // le voci senza ripetibilità per livello (rilievi di versioni precedenti) non si confrontano
    const items: SolidityItem[] = (fact.solidityItems ?? []).filter((x) => x.byLevel);
    if (!items.length) continue;
    const cardParts = all.filter((f) => fact.findings.includes(f.id) && RULE_MOMENT[f.ruleId]);
    for (const x of items) {
      // la voce del fatto è quella di una sezione delle schede citate
      const twin = cardParts.flatMap((p) => solidityItems([p])).find((y) => y.tool === x.tool && y.momentId === x.momentId && y.site === x.site && y.seen === x.seen && y.of === x.of && !!y.manual === !!x.manual && y.level === x.level);
      out.push(twin ? null : `Fatto ${fact.n} (${x.tool}, ${x.moment}, ${x.site}): ${fmt(x)} non corrisponde a nessuna sezione delle schede ${fact.findings.join(', ')}.`);
      const c = x.residual ? null : cellOf(x.tool, x.momentId, x.site);
      if (x.residual) {
        const d = residualDisagreement(i, origin(x.site), x);
        out.push(d ? `Fatto ${fact.n} (${x.tool}, ${x.moment}, ${x.site}): ${d.replace('la scheda', 'il fatto')}.` : null);
      }
      if (c) {
        const d = cellDisagreement(x, c.row, c.cell);
        out.push(d ? `Fatto ${fact.n} (${x.tool}, ${x.moment}, ${x.site}): ${d.replace('la scheda', 'il fatto')}.` : null);
      }
      // «identificativi»: almeno un cookie o una chiave di storage dello strumento, nel momento e sul sito
      if (x.level === 'identificativo') {
        const r = repeatsFor(i.sessions, origin(x.site), (t) => vendorKey(t) === x.tool, x.momentId, { atLeast: 'identificativo' });
        // dopo la scelta vale anche un identificativo rimasto nel browser (scritto prima e non riscritto)
        const resid = repeatsFor(i.sessions, origin(x.site), (t) => vendorKey(t) === x.tool, x.momentId, { atLeast: 'identificativo', residual: true });
        const found = r.seen > 0 || r.manualOnly || resid.seen > 0 || resid.manualOnly;
        out.push(found ? null : `Fatto ${fact.n}: «identificativi» per ${x.tool} (${x.moment}, ${x.site}), ma nei dati non c'è alcun cookie o chiave di storage dello strumento.`);
      }
    }
    // una frase unica vale solo se tutti gli strumenti hanno lo stesso livello e la stessa ripetibilità
    const phrases = new Set(items.map(itemPhrase));
    const single = /^(Osservato|Ripetibilità)\b/.test(fact.solidity);
    out.push(single && phrases.size > 1 ? `Fatto ${fact.n}: una frase unica («${fact.solidity}») per strumenti con livello o ripetibilità diversi (${[...phrases].join(' · ')}).` : null);
    if (single && /prova: identificativi/.test(fact.solidity)) {
      const without = [...new Set(items.filter((x) => x.level !== 'identificativo').map((x) => x.tool))];
      out.push(without.length ? `Fatto ${fact.n}: «prova: identificativi» ma ${without.join(', ')} senza identificativi.` : null);
    }
    // l'elenco per strumento riporta ogni voce
    if (!single) for (const x of items) out.push(fact.solidity.includes(itemPhrase(x)) ? null : `Fatto ${fact.n}: la solidità non riporta ${x.tool} (${x.moment}, ${x.site}: ${itemPhrase(x)}).`);
  }
  return out;
}
