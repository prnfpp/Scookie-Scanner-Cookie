import { CATEGORY_LABEL, cookieActivity, cookieVendor, executedScenario, groupBy, isConsentModeDeniedPing, requestEvidenceLevel, requestVendor } from '../rules/helpers.js';
import type { ComparisonRow, Finding, SessionResult } from '../types.js';
import { NON_TECHNICAL } from '../types.js';
import { firstLayerOf } from './banner-layer.js';
import { NO_STATS_CATEGORY } from '../rules/regole/struttura-banner.js';
import { companyKey, momentsOf, summaryItems, vendorKey } from './summary.js';
import { expandFindings } from './parts.js';

/**
 * Dati della Parte A del rapporto ("Il quadro"): scenari, matrice fornitori × momenti, fatti principali, limiti.
 * Sono dati puri (si salvano in dati.json): il PDF e l'HTML interattivo li disegnano senza ricalcolarli.
 */

export type Audience = 'DPO' | 'Marketing' | 'Sviluppo';
export type CellState = 'attivo' | 'risorse' | 'non-osservato' | 'non-verificabile';

export const MOMENTS = [
  { id: 'prima', scenario: 'nessuna-azione', label: 'Prima della scelta' },
  { id: 'rifiuta', scenario: 'rifiuta', label: 'Dopo il rifiuto' },
  { id: 'accetta', scenario: 'accetta', label: "Dopo l'accettazione" },
  { id: 'revoca', scenario: 'revoca', label: 'Dopo la revoca' },
] as const;
export type MomentId = (typeof MOMENTS)[number]['id'];

export interface MatrixCell {
  site: string;
  state: CellState;
  /** Ripetizioni automatiche in cui il fatto compare, su quelle eseguite (assente per le sole sessioni manuali). */
  seen?: number;
  of?: number;
  manual?: boolean;
  /** Osservato anche (o solo) in una sessione manuale. */
  manualSeen?: boolean;
  /** Revoca simulata con l'API del gestore: la cella ha prova più debole. */
  simulated?: boolean;
}
export interface MatrixRow {
  vendor: string;
  tools: string[];
  declared: string;
  cells: Record<MomentId, MatrixCell[]>;
}

export interface ScenarioRow {
  scenario: string;
  label: string;
  what: string;
  sites: { site: string; state: 'eseguito' | 'non applicabile' | 'non eseguito'; sessions: number; note?: string }[];
}

export interface Fact {
  n: number;
  title: string;
  what: string;
  why: string;
  solidity: string;
  audience: Audience[];
  findings: string[];
  severity: Finding['severity'];
  /** Siti e momenti del fatto, per i filtri dell'HTML interattivo. */
  sites: string[];
  moments: string[];
}

export interface Quadro {
  scenari: ScenarioRow[];
  matrice: { moments: { id: MomentId; label: string }[]; rows: MatrixRow[]; omitted: number };
  fatti: Fact[];
  limiti: string[];
  /** Elementi dichiarati in una categoria e osservati in un'altra, per la tabella "dichiarato come / osservato come". */
  discrepanze: { name: string; site: string; declared: string; observed: string }[];
  discrepanzeAltre: number;
}

const host = (s: string) => {
  try {
    return new URL(s).hostname;
  } catch {
    return s;
  }
};

const SCENARIO_WHAT: Record<string, [string, string]> = {
  'nessuna-azione': ['Arrivo senza scelta', 'si apre il sito e non si tocca il banner'],
  rifiuta: ['Rifiuto', 'si rifiuta tutto dal banner'],
  accetta: ['Accetto', 'si accetta tutto dal banner'],
  personalizza: ['Scelta per categoria', 'si accettano solo alcune categorie (statistica)'],
  revoca: ['Revoca', 'dopo aver accettato si riapre il banner e si rifiuta'],
  chiudi: ['Chiusura con la X', 'si chiude il banner con la X, senza scegliere'],
};
const listIt = (xs: string[]) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} e ${xs[xs.length - 1]}`);
const SCENARIO_ORDER = ['nessuna-azione', 'rifiuta', 'accetta', 'personalizza', 'revoca', 'chiudi'];

/** Parole semplici al posto dei nomi tecnici dei segnali di Consent Mode, nei testi della Parte A. */
const PLAIN: [RegExp, string][] = [
  [/analytics_storage/g, 'consenso alla statistica'],
  [/ad_user_data/g, 'uso dei dati a fini pubblicitari'],
  [/ad_personalization/g, 'personalizzazione pubblicitaria'],
  [/ad_storage/g, 'consenso alla pubblicità'],
];
export const plain = (t: string) => PLAIN.reduce((x, [re, w]) => x.replace(re, w), t);

const isAuto = (s: SessionResult) => !s.manual && !s.replay;
const valid = (s: SessionResult) => !s.blocked && !s.unreachable;

/** Per ogni azienda: strumenti e livello di attività osservati in una sessione, nel momento dato. */
function activity(s: SessionResult, moment: MomentId): Map<string, { tools: Set<string>; active: boolean }> {
  const out = new Map<string, { tools: Set<string>; active: boolean }>();
  const add = (tool: string, active: boolean) => {
    const k = companyKey(tool);
    const e = out.get(k) ?? { tools: new Set<string>(), active: false };
    e.tools.add(tool);
    e.active ||= active;
    out.set(k, e);
  };
  const cookies = s.cookies.filter((c) => (moment === 'prima' ? c.phase === 'prima' && NON_TECHNICAL.has(c.classification.category) : cookieActivity(c, moment === 'revoca' ? 'revoca' : 'scelta')));
  for (const c of cookies) add(cookieVendor(c), true);
  const reqs = s.requests.filter(
    (r) => r.tracker && NON_TECHNICAL.has(r.tracker.category) && !isConsentModeDeniedPing(r) && (moment === 'prima' ? r.phase === 'prima' : moment === 'revoca' ? r.stage === 'revoca' : r.phase === 'dopo'),
  );
  for (const [v, rs] of groupBy(reqs, requestVendor)) add(v, requestEvidenceLevel(rs) === 'raccolta');
  return out;
}

function cellFor(sessions: SessionResult[], site: string, moment: (typeof MOMENTS)[number], vendor: string, reps: number): MatrixCell {
  const here = sessions.filter((s) => s.site === site && s.scenario === moment.scenario && executedScenario(s) && (moment.id !== 'revoca' || s.revocation?.outcome === 'eseguita'));
  const name = host(site);
  if (!here.length) return { site: name, state: 'non-verificabile' };
  const perSession = here.map((s) => ({ s, a: activity(s, moment.id).get(vendor) }));
  const state: CellState = perSession.some((x) => x.a?.active) ? 'attivo' : perSession.some((x) => x.a) ? 'risorse' : 'non-osservato';
  const simulated = moment.id === 'revoca' && here.some((s) => s.revocation?.via === 'api');
  const auto = perSession.filter((x) => isAuto(x.s));
  const manualSeen = perSession.some((x) => !isAuto(x.s) && (state === 'attivo' ? x.a?.active : !!x.a));
  if (!auto.length) return { site: name, state, manual: true, ...(simulated ? { simulated } : {}) };
  if (state === 'non-osservato') return { site: name, state, of: Math.max(reps, new Set(auto.map((x) => x.s.repeat ?? 1)).size), seen: 0, ...(simulated ? { simulated } : {}) };
  // una ripetizione conta se in una sua sessione compare lo stesso livello di attività
  const repeats = new Set(auto.map((x) => x.s.repeat ?? 1));
  const seenIn = new Set(auto.filter((x) => (state === 'attivo' ? x.a?.active : !!x.a)).map((x) => x.s.repeat ?? 1));
  return { site: name, state, seen: seenIn.size, of: Math.max(repeats.size, 1), ...(manualSeen && seenIn.size === 0 ? { manualSeen } : {}), ...(simulated ? { simulated } : {}) };
}

/** Come ripetibilità in parole semplici, per i fatti principali. */
function solidityText(fs: Finding[]): string {
  const withR = fs.find((f) => f.repeats);
  const r = withR?.repeats;
  const parts: string[] = [];
  const one = (p: { seen: number; of: number; manual?: boolean }) =>
    p.manual ? 'una sola sessione manuale, non ripetuta: da confermare' : p.of > 1 ? (p.seen === p.of ? `tutte e ${p.of} le ripetizioni` : `${p.seen} delle ${p.of} ripetizioni`) : 'una sessione automatica';
  if (r) {
    const sites = r.perSite ?? [];
    const labels = new Set(sites.map(one));
    parts.push(sites.length > 1 && labels.size > 1 ? `osservato ${sites.map((p) => `su ${p.host}: ${one(p)}`).join('; ')}` : `osservato in ${one(r)}`);
  } else parts.push('ripetibilità non determinata');
  const levels = fs.map((f) => f.evidenceLevel).filter(Boolean);
  const best = levels.includes('identificativo') ? 'identificativi scritti nel browser' : levels.includes('raccolta') ? 'dati inviati al fornitore' : levels.includes('risorsa') ? 'solo risorse scaricate, senza dati inviati' : '';
  if (best) parts.push(`prova: ${best}`);
  if (fs.some((f) => f.evidenceCaveat)) parts.push('in parte osservato dopo una revoca simulata via API: prova più debole');
  const text = parts.join('; ');
  return text.charAt(0).toUpperCase() + text.slice(1) + '.';
}

const AUDIENCE_BY_RULE: Record<string, Audience[]> = {
  'dati-personali-a-terzi': ['DPO', 'Marketing', 'Sviluppo'],
  'consenso-concesso-dopo-rifiuto': ['DPO', 'Marketing', 'Sviluppo'],
  'consent-mode-predefinito-concesso': ['Marketing', 'Sviluppo'],
  'consent-mode-senza-consenso': ['Marketing', 'Sviluppo'],
  'categoria-incoerente': ['DPO', 'Marketing'],
  'tecnico-solo-dopo-consenso': ['DPO', 'Marketing'],
  'revoca-non-eseguibile': ['DPO', 'Sviluppo'],
  'struttura-banner': ['DPO', 'Sviluppo'],
  'ambiente-di-sviluppo': ['Sviluppo'],
  'cookie-dati-personali': ['DPO', 'Sviluppo'],
};
const TRACKING_AUDIENCE: Audience[] = ['DPO', 'Marketing'];

export function audienceOf(fs: Finding[]): Audience[] {
  const set = new Set<Audience>();
  for (const f of fs) for (const a of AUDIENCE_BY_RULE[f.ruleId] ?? TRACKING_AUDIENCE) set.add(a);
  return (['DPO', 'Marketing', 'Sviluppo'] as Audience[]).filter((a) => set.has(a));
}

function normsText(fs: Finding[]): string {
  const count = new Map<string, { title: string; n: number }>();
  for (const f of fs) for (const nr of f.norms) count.set(nr.key, { title: nr.title, n: (count.get(nr.key)?.n ?? 0) + 1 });
  const list = [...count.values()].sort((a, b) => b.n - a.n);
  if (!list.length) return 'Nessun riferimento normativo collegato a questo fatto.';
  return `Il fatto è collegato a: ${list.slice(0, 3).map((x) => x.title).join('; ')}${list.length > 3 ? (list.length === 4 ? ' e un altro riferimento' : ` e altri ${list.length - 3} riferimenti`) : ''}.`;
}

export interface QuadroInput {
  sessions: SessionResult[];
  findings: Finding[];
  comparison: ComparisonRow[];
  repetitions: number;
  scenarios: string[];
  /** User agent delle sessioni automatiche (per il limite "browser automatico"). */
  userAgent?: string;
  /** Categorie dichiarate per fornitore (chiave companyKey), anche senza cookie osservati. */
  declaredByVendor?: Map<string, Set<string>>;
}

export function buildQuadro(i: QuadroInput): Quadro {
  const sessions = i.sessions.filter(valid);
  const sites = [...new Set(sessions.map((s) => s.site))];

  // categoria sempre attiva in cui il sito ha messo gli strumenti di statistica (dal confronto con l'elenco dichiarato)
  const statsNotSeparable = (site: string) => {
    const cats = [
      ...new Set(i.comparison.filter((r) => r.site === site && r.observedCategory === 'statistica' && r.declaredAlwaysActive && r.status === 'dichiarato').flatMap((r) => r.declaredCategories)),
    ];
    return cats.length
      ? `la statistica non è separabile: è nella categoria ${cats.map((c) => `"${c}"`).join(', ')}, sempre attiva; al secondo livello si scelgono solo le altre categorie (scenario non eseguito)`
      : 'il banner non ha una categoria statistica separata';
  };
  // 1. Scenari: eseguiti o non applicabili, per sito
  const scenari: ScenarioRow[] = SCENARIO_ORDER.filter((sc) => i.scenarios.includes(sc) || sessions.some((s) => s.scenario === sc)).map((sc) => ({
    scenario: sc,
    label: SCENARIO_WHAT[sc]?.[0] ?? sc,
    what: SCENARIO_WHAT[sc]?.[1] ?? '',
    sites: sites.map((site) => {
      const list = sessions.filter((s) => s.site === site && s.scenario === sc);
      const done = list.filter((s) => executedScenario(s) && (sc !== 'revoca' || s.revocation?.outcome === 'eseguita'));
      if (done.length) return { site: host(site), state: 'eseguito' as const, sessions: done.length, ...(sc === 'revoca' && done.some((s) => s.revocation?.via === 'api') ? { note: 'revoca simulata via API' } : {}) };
      if (!list.length) {
        // nessuna sessione con scelta perché il sito non ha banner né gestore: non applicabile, non "non previsto"
        const siteNoBanner = sessions.filter((s) => s.site === site).every((s) => !s.interaction.bannerVisibleBefore && !s.interaction.detectedCmps.length);
        return siteNoBanner
          ? { site: host(site), state: 'non applicabile' as const, sessions: 0, note: 'il sito non ha banner né gestore del consenso' }
          : { site: host(site), state: 'non eseguito' as const, sessions: 0, note: 'scenario non previsto per questo sito' };
      }
      const o = list[0].interaction;
      const noBanner = !o.bannerVisibleBefore && !o.detectedCmps.length;
      const ba = sessions.find((s) => s.site === site && s.bannerAnalysis)?.bannerAnalysis;
      const fl = ba ? firstLayerOf(ba, sessions, site) : undefined;
      const noStats = sc === 'personalizza' && list.every((x) => NO_STATS_CATEGORY.test(x.interaction.detail));
      const closeIsReject = sc === 'chiudi' && !!fl?.close.find((c) => fl.reject.includes(c));
      const noClose = sc === 'chiudi' && list.every((x) => x.interaction.outcome === 'non-trovato');
      const why = noBanner
        ? 'nessun banner'
        : noStats
          ? statsNotSeparable(site)
          : closeIsReject
            ? 'la chiusura coincide con il comando di rifiuto'
            : noClose
              ? 'il primo livello del banner non ha una X di chiusura'
              : sc === 'revoca' && list[0].revocation
                ? 'comando di revoca non utilizzabile'
                : 'scelta non eseguita';
      const na = noBanner || noStats || closeIsReject || noClose || o.outcome === 'non-applicabile';
      return { site: host(site), state: na ? ('non applicabile' as const) : ('non eseguito' as const), sessions: 0, note: why };
    }),
  }));

  // 2. Matrice: aziende × momenti
  const vendors = new Map<string, Set<string>>();
  for (const m of MOMENTS)
    for (const s of sessions.filter((x) => x.scenario === m.scenario)) for (const [v, a] of activity(s, m.id)) vendors.set(v, new Set([...(vendors.get(v) ?? []), ...a.tools]));
  const cookieNamesOf = (v: string) => new Set(sessions.flatMap((s) => s.cookies).filter((c) => companyKey(cookieVendor(c)) === v).map((c) => c.name));
  const rows: MatrixRow[] = [...vendors].map(([vendor, tools]) => {
    const names = cookieNamesOf(vendor);
    const rel = i.comparison.filter((r) => r.kind === 'cookie' && names.has(r.name));
    const declaredCats = [...new Set([...rel.filter((r) => r.status !== 'non-dichiarato').flatMap((r) => r.declaredCategories), ...(i.declaredByVendor?.get(vendor) ?? [])])].filter((c) => c && c !== 'categoria non indicata');
    const declared = declaredCats.length ? declaredCats.join('; ') : rel.length ? "non nell'elenco dichiarato" : '—';
    const cells = Object.fromEntries(MOMENTS.map((m) => [m.id, sites.map((site) => cellFor(sessions, site, m, vendor, i.repetitions))])) as Record<MomentId, MatrixCell[]>;
    return { vendor, tools: [...tools].sort(), declared, cells };
  });
  // prima le aziende attive dove non si dovrebbe (prima della scelta, dopo il rifiuto, dopo la revoca), poi le altre
  const unexpected = (r: MatrixRow) => (['prima', 'rifiuta', 'revoca'] as MomentId[]).some((m) => r.cells[m].some((c) => c.state === 'attivo'));
  const rank = (r: MatrixRow) => (unexpected(r) ? 0 : 1);
  rows.sort((a, b) => rank(a) - rank(b) || a.vendor.localeCompare(b.vendor));
  const MAX_ROWS = 14;

  // 4. Fatti principali: i punti della sintesi per causa, con lo stesso schema
  const items = summaryItems(i.findings).slice(0, 8);
  const fatti: Fact[] = items.map((it, k) => {
    // solo le sezioni dei momenti del fatto: la scheda di un fornitore può contenerne di altri momenti
    const flat = expandFindings(it.findings).filter((p) => momentsOf([p]).every((m) => it.moments.includes(m)));
    const moments = it.moments.filter((m) => !/confronto tra tutte/.test(m)).map((m) => (m === 'arrivo senza scelta' ? "all'arrivo sul sito, senza alcuna scelta" : m));
    // gli strumenti già nominati nel titolo non si ripetono; gli altri si aggiungono, così titolo e testo dicono lo stesso
    const extra = [...new Set(flat.flatMap((p) => (p.subjects ?? []).slice(0, 1)).map(vendorKey))].filter((t) => !it.title.includes(t));
    // il titolo non cita il sito se il fatto riguarda più siti (lo dice "Si osserva…")
    const title = plain(it.hosts.length > 1 ? it.title.replace(new RegExp(` \\((${it.hosts.map((h) => h.replace(/\./g, '\\.')).join('|')})\\)$`), '') : it.title);
    return {
      n: k + 1,
      title,
      what: `Si osserva ${moments.length ? listIt(moments) : 'nel confronto tra tutte le sessioni'}, su ${listIt(it.hosts)}.${extra.length ? ` ${extra.length === 1 ? 'Altro strumento interessato' : 'Altri strumenti interessati'}: ${listIt(extra)}.` : ''}`,
      why: normsText(flat),
      solidity: solidityText(flat),
      audience: audienceOf(flat),
      findings: [...new Set(it.findings.map((f) => f.id))],
      severity: it.severity,
      sites: it.hosts,
      moments,
    };
  });

  // 3. Discrepanze dichiarato / osservato
  const disc = i.comparison.filter((r) => (r.categoryIssue === 'incoerente' || r.status === 'non-dichiarato') && r.observedCategory && NON_TECHNICAL.has(r.observedCategory));
  const discAll = [...groupBy(disc, (r) => `${r.name}|${r.status === 'non-dichiarato' ? '' : r.declaredCategories.join('; ')}|${r.observedCategory ?? ''}`).values()].map((rs) => ({
    name: rs[0].name,
    site: [...new Set(rs.map((r) => host(r.site)))].join(', '),
    declared: rs[0].status === 'non-dichiarato' ? 'non presente nell\'elenco' : rs[0].declaredCategories.join('; '),
    observed: rs[0].observedCategory ? (CATEGORY_LABEL[rs[0].observedCategory] ?? rs[0].observedCategory) : '',
  }));
  const discrepanze = discAll.slice(0, 6);

  // 6. Limiti che cambiano la lettura, scelti in base ai dati
  const limiti: string[] = [];
  const skipped = scenari.flatMap((sc) => {
    // stesso motivo su più siti: una voce sola
    const byNote = groupBy(sc.sites.filter((x) => x.state !== 'eseguito'), (x) => x.note ?? x.state);
    return [...byNote].map(([note, xs]) => `${sc.label}: ${listIt(xs.map((x) => x.site))} (${note})`);
  });
  if (skipped.length) limiti.push(`Momenti non verificati: ${skipped.join('; ')}. Per questi momenti il rapporto non descrive il comportamento del sito.`);
  // percorsi registrati interrotti: le pagine dopo il punto di arresto (es. il preventivo) non sono state viste
  const replays = sessions.filter((s) => s.replay);
  const cut = replays.filter((s) => s.replay!.stepsDone < s.replay!.stepsTotal);
  if (cut.length)
    limiti.push(
      `Percorso registrato interrotto in ${cut.length} ${cut.length === 1 ? 'sessione' : 'sessioni'} su ${replays.length} (${[...new Set(cut.map((s) => `passo ${s.replay!.stepsDone + 1} di ${s.replay!.stepsTotal}`))].join(', ')}): le pagine successive del percorso (moduli, preventivi) non sono state raggiunte e l'eventuale passaggio a terzi dei dati inseriti nei moduli non è valutato.`,
    );
  if (sessions.some((s) => s.revocation?.via === 'api')) limiti.push('La revoca è stata simulata con un comando dato al gestore del consenso (via API), senza cliccare sull\'interfaccia, su almeno un sito: i fatti osservati dopo la revoca hanno prova più debole.');
  if (i.repetitions <= 1) limiti.push('Ogni scenario è stato eseguito una sola volta: per nessun fatto è determinato se si ripete (ripetibilità non determinata).');
  if (i.userAgent && /Headless|ScookieAudit/i.test(i.userAgent))
    limiti.push(
      `Browser automatico senza finestra, che si dichiara nello user agent (${/ScookieAudit\/[\d.]+/.exec(i.userAgent)?.[0] ?? 'HeadlessChrome'}): con un browser comune alcuni fornitori possono comportarsi diversamente; gli strumenti che si attivano solo con un browser comune non sono osservati (possibile sottostima).`,
    );
  limiti.push('Campione: sono state visitate solo le pagine e i percorsi indicati nell\'appendice "Metodo e perimetro"; comportamenti presenti altrove non sono coperti.');
  limiti.push(
    i.findings.some((f) => f.ruleId === 'endpoint-server-side')
      ? 'Tracciamento lato server: parte dei dati passa da un indirizzo del sito e i destinatari finali non sono visibili dal browser.'
      : 'Aree riservate e tracciamento lato server: le pagine dietro accesso non sono visitate e i destinatari di eventuali invii lato server non sono visibili dal browser.',
  );

  return { scenari, matrice: { moments: MOMENTS.map((m) => ({ id: m.id, label: m.label })), rows: rows.slice(0, MAX_ROWS), omitted: Math.max(0, rows.length - MAX_ROWS) }, fatti, limiti: limiti.slice(0, 8), discrepanze, discrepanzeAltre: Math.max(0, discAll.length - 6) };
}
