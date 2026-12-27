import { CATEGORY_LABEL, cookieVendor, deniedPingsFor, executedScenario, groupBy, maxLevel, momentSessions, repeatsFor, requestVendor, isConsentModeDeniedPing, RULE_MOMENT, toolActivity, type EvidenceLevel, type RepeatMoment } from '../rules/helpers.js';
import { levelWords, momentWords } from './repeats.js';
import type { ComparisonRow, Finding, SessionResult } from '../types.js';
import { NON_TECHNICAL } from '../types.js';
import { firstLayerOf } from './banner-layer.js';
import { NO_STATS_CATEGORY } from '../rules/regole/struttura-banner.js';
import { companyKey, momentsOf, summaryItems, vendorKey } from './summary.js';

/**
 * Dati della Parte A del rapporto ("Il quadro"): scenari, matrice fornitori × momenti, fatti principali, limiti.
 * Sono dati puri (si salvano in dati.json): il PDF e l'HTML interattivo li disegnano senza ricalcolarli.
 */

export type Audience = 'DPO' | 'Marketing' | 'Sviluppo';
export type CellState = 'attivo' | 'risorse' | 'non-osservato' | 'non-verificabile';

export const MOMENTS = [
  // prima della scelta: fase precedente alla scelta di tutte le sessioni (come nelle schede), non solo "nessuna azione"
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
  /** Livello di prova più forte osservato nella cella. */
  level?: EvidenceLevel;
  /** "Attivo" solo per ping di Consent Mode con consenso negato: dati inviati, nessun cookie o identificativo. */
  consentModeOnly?: boolean;
  /** Nessuna attività, ma ping di Consent Mode con tutto il consenso negato (hanno la loro scheda). */
  deniedPings?: boolean;
  /** Stato solo manuale: cosa si vede nelle ripetizioni automatiche (es. solo risorse in 3 su 3). */
  auto?: { state: CellState; seen: number; of: number };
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
  /** Voci della solidità (strumento × momento × sito), per i controlli di coerenza con Mappa e schede. */
  solidityItems: SolidityItem[];
  audience: Audience[];
  findings: string[];
  severity: Finding['severity'];
  /** Siti e momenti del fatto, per i filtri dell'HTML interattivo. */
  sites: string[];
  moments: string[];
}

export interface Quadro {
  scenari: ScenarioRow[];
  matrice: { moments: { id: MomentId; label: string }[]; rows: MatrixRow[] };
  fatti: Fact[];
  limiti: string[];
  /** Elementi dichiarati in una categoria e osservati in un'altra, per la tabella "dichiarato come / osservato come". */
  discrepanze: { name: string; site: string; declared: string; observed: string }[];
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

const valid = (s: SessionResult) => !s.blocked && !s.unreachable;

/** Per ogni azienda: strumenti e livello di attività osservati in una sessione, nel momento dato (come repeatsFor). */
function activity(s: SessionResult, moment: MomentId): Map<string, { tools: Set<string>; active: boolean }> {
  const out = new Map<string, { tools: Set<string>; active: boolean }>();
  for (const [tool, a] of toolActivity(s, moment)) {
    const k = companyKey(tool);
    const e = out.get(k) ?? { tools: new Set<string>(), active: false };
    e.tools.add(tool);
    e.active ||= a.level !== 'risorsa';
    out.set(k, e);
  }
  return out;
}

/**
 * Cella della Mappa: azienda × sito × momento, con la stessa funzione delle schede e dei fatti (repeatsFor). Lo stato
 * è il livello più forte osservato (anche in una sessione manuale); le ripetizioni contano solo se vi compare quel
 * livello. Se il livello è solo nelle sessioni manuali, la cella dice anche cosa si vede nelle ripetizioni automatiche.
 */
export function cellFor(sessions: SessionResult[], site: string, moment: (typeof MOMENTS)[number], vendor: string, reps: number): MatrixCell {
  const name = host(site);
  const match = (t: string) => companyKey(t) === vendor;
  const any = repeatsFor(sessions, site, match, moment.id, { repetitions: reps });
  if (any.unverifiable) return { site: name, state: 'non-verificabile' };
  const top = maxLevel(any.autoLevel, any.manualLevel);
  const state: CellState = !top ? 'non-osservato' : top === 'risorsa' ? 'risorse' : 'attivo';
  const simulated = moment.id === 'revoca' && momentSessions(sessions, site, 'revoca').some((s) => s.revocation?.via === 'api');
  const sim = {
    ...(simulated ? { simulated } : {}),
    ...(state !== 'attivo' && deniedPingsFor(sessions, site, match, moment.id) ? { deniedPings: true } : {}),
  };
  if (!any.of) return { site: name, state, manual: true, ...(top ? { level: top } : {}), ...sim };
  if (!top) return { site: name, state, seen: 0, of: any.of, ...sim };
  const r = repeatsFor(sessions, site, match, moment.id, { atLeast: state === 'attivo' ? 'raccolta' : 'risorsa', repetitions: reps });
  const auto = r.manualOnly && r.autoLevel ? { auto: { state: (r.autoLevel === 'risorsa' ? 'risorse' : 'attivo') as CellState, seen: r.autoSeen, of: r.of } } : {};
  const cm = state === 'attivo' && top === 'raccolta' && r.consentModeOnly ? { consentModeOnly: true } : {};
  return { site: name, state, seen: r.seen, of: r.of, level: top, ...(r.manualOnly ? { manualSeen: true } : {}), ...auto, ...sim, ...cm };
}

/** Una voce della solidità di un fatto: strumento × momento × sito, con livello e ripetibilità (dalla scheda). */
export interface SolidityItem {
  tool: string;
  /** Momento del rilievo (come in repeatsFor) e in parole. */
  momentId: RepeatMoment;
  moment: string;
  site: string;
  level?: EvidenceLevel;
  seen: number;
  of: number;
  manual?: boolean;
  consentModeOnly?: boolean;
  auto?: { level: EvidenceLevel; seen: number; of: number };
  /** Dati inviati in più ripetizioni dell'identificativo (es. cookie 1/3, invii 3/3). */
  also?: { level: 'raccolta'; seen: number; of: number; consentModeOnly?: boolean };
  /** Ripetibilità calcolata per livello (repeatsFor): solo queste voci si confrontano con la Mappa nei controlli. */
  byLevel?: boolean;
  /** Identificativi rimasti nel browser (scritti prima della scelta, non riscritti): non sono attività, la Mappa non li conta. */
  residual?: boolean;
}

/** Voci di solidità dei rilievi di tracciamento di un fatto: una per strumento, momento e sito. */
export function solidityItems(fs: Finding[]): SolidityItem[] {
  return fs
    .filter((f) => RULE_MOMENT[f.ruleId] && f.subjects?.[0] && f.repeats)
    .flatMap((f) =>
      (f.repeats!.perSite?.length ? f.repeats!.perSite : [{ ...f.repeats!, host: host(f.site) }]).map((p) => ({
        tool: vendorKey(f.subjects![0]),
        momentId: RULE_MOMENT[f.ruleId],
        moment: momentWords(f),
        site: p.host,
        level: p.level ?? f.evidenceLevel,
        seen: p.seen,
        of: p.of,
        ...(p.manual ? { manual: true } : {}),
        ...(p.consentModeOnly ? { consentModeOnly: true } : {}),
        ...(p.auto ? { auto: p.auto } : {}),
        ...(p.also ? { also: p.also } : {}),
        ...(p.level ? { byLevel: true } : {}),
        ...((f.key ?? '').includes('|residui|') ? { residual: true } : {}),
      })),
    );
}

const repWords = (x: { seen: number; of: number; manual?: boolean; auto?: SolidityItem['auto'] }) =>
  x.manual
    ? `solo in una sessione manuale, da confermare${x.auto ? ` (nelle ripetizioni automatiche: ${levelWords(x.auto.level)}, ${x.auto.seen}/${x.auto.of})` : ''}`
    : x.of > 1
      ? `${x.seen}/${x.of}`
      : 'una sessione automatica';
/** Voce in forma breve: «identificativi, 3/3», «dati inviati senza cookie pubblicitari (Consent Mode), 3/3». */
export const itemPhrase = (x: SolidityItem) =>
  [x.residual ? 'identificativi rimasti nel browser, non riscritti' : levelWords(x.level, x.consentModeOnly), repWords(x)].filter(Boolean).join(', ') + (x.also ? `; ${levelWords(x.also.level, x.also.consentModeOnly)}, ${x.also.seen}/${x.also.of}` : '');

/**
 * Solidità della prova di un fatto, strumento per strumento: livello di prova e ripetibilità di ciascuno, come nella
 * scheda e nella Mappa. Un solo strumento con un solo livello e una sola ripetibilità: la frase di sempre; altrimenti
 * un elenco («Google Analytics: identificativi, 3/3 · Google Ads: dati inviati senza cookie pubblicitari (Consent
 * Mode), 3/3»), per momento e per sito solo dove differiscono.
 */
function solidityText(fs: Finding[]): string {
  const items = solidityItems(fs);
  const caveat = fs.some((f) => f.evidenceCaveat) ? 'in parte osservato dopo una revoca simulata via API: prova più debole' : '';
  const cap = (t: string) => t.charAt(0).toUpperCase() + t.slice(1) + '.';
  if (items.length) {
    const tools = [...new Set(items.map((x) => x.tool))];
    const phrases = new Set(items.map(itemPhrase));
    // una frase sola solo se dice tutto: con dati inviati più ripetuti dell'identificativo si usa l'elenco
    if (tools.length === 1 && phrases.size === 1 && !items[0].also) {
      const x = items[0];
      const rep = x.manual ? `osservato ${repWords(x)}` : x.of > 1 ? `osservato in ${x.seen === x.of ? `tutte e ${x.of} le ripetizioni` : `${x.seen} delle ${x.of} ripetizioni`}` : 'osservato in una sessione automatica';
      const lvl = x.level === 'identificativo' ? 'identificativi scritti nel browser' : x.level === 'raccolta' ? (x.consentModeOnly ? 'dati inviati al fornitore senza cookie pubblicitari (Consent Mode)' : 'dati inviati al fornitore') : x.level === 'risorsa' ? 'solo risorse scaricate, senza dati inviati' : '';
      return cap([rep, lvl ? `prova: ${lvl}` : '', caveat].filter(Boolean).join('; '));
    }
    const perTool = tools.map((tool) => {
      const mine = items.filter((x) => x.tool === tool);
      // nel testo il nome è quello dei titoli; il confronto tra voci resta sul nome della classificazione
      const name = tool === 'Facebook' ? 'Meta (Facebook)' : tool;
      if (new Set(mine.map(itemPhrase)).size === 1) return `${name}: ${itemPhrase(mine[0])}`;
      const moments = [...new Set(mine.map((x) => x.moment))];
      const bySite = (at: SolidityItem[]) => `(${at.map((x) => `${x.site}: ${itemPhrase(x)}`).join('; ')})`;
      // un solo momento (lo dice già il fatto): i siti tra parentesi; più momenti: momento per momento
      if (moments.length === 1) return `${name} ${bySite(mine)}`;
      return `${name}: ${moments
        .map((m) => {
          const at = mine.filter((x) => x.moment === m);
          return new Set(at.map(itemPhrase)).size === 1 ? `${m} ${itemPhrase(at[0])}` : `${m} ${bySite(at)}`;
        })
        .join('; ')}`;
    });
    return `${perTool.join(' · ')}${caveat ? ` · ${caveat}` : ''}.`;
  }
  // fatti senza rilievi di tracciamento (dati personali, segnali di consenso, banner): ripetibilità delle schede
  const one = (p: { seen: number; of: number; manual?: boolean }) =>
    p.manual ? 'una sola sessione manuale, non ripetuta: da confermare' : p.of > 1 ? (p.seen === p.of ? `tutte e ${p.of} le ripetizioni` : `${p.seen} delle ${p.of} ripetizioni`) : 'una sessione automatica';
  const text = (r: NonNullable<Finding['repeats']>) => {
    const sites = r.perSite ?? [];
    return sites.length > 1 && new Set(sites.map(one)).size > 1 ? sites.map((p) => `su ${p.host}: ${one(p)}`).join('; ') : one(r);
  };
  const reps = [...new Set(fs.filter((f) => f.repeats).map((f) => text(f.repeats!)))];
  const inIt = (t: string) => (t.startsWith('su ') || t.startsWith('una sola') ? t : `in ${t}`);
  // ripetibilità diverse tra le schede (es. dati dei moduli a più fornitori): una voce per fornitore, mai un elenco anonimo
  const byVendor = [...groupBy(fs.filter((f) => f.repeats && f.subjects?.length), (f) => f.subjects![0])].map(([v, list]) => `${v}: ${[...new Set(list.map((f) => inIt(text(f.repeats!))))].join(', ')}`);
  const parts: string[] = [
    !reps.length
      ? 'ripetibilità non determinata'
      : reps.length === 1
        ? `osservato ${inIt(reps[0])}`
        : byVendor.length > 1 && byVendor.length === new Set(fs.filter((f) => f.repeats).map((f) => f.subjects?.[0])).size
          ? byVendor.join(' · ')
          : `osservato ${reps.map(inIt).join(' · ')}`,
  ];
  const levels = fs.map((f) => f.evidenceLevel).filter(Boolean);
  const kinds = new Set(levels);
  // livelli diversi tra le schede: non si dichiara il più forte per tutte
  const best = kinds.size > 1 ? '' : levels.includes('identificativo') ? 'identificativi scritti nel browser' : levels.includes('raccolta') ? 'dati inviati al fornitore' : levels.includes('risorsa') ? 'solo risorse scaricate, senza dati inviati' : '';
  if (best) parts.push(`prova: ${best}`);
  if (caveat) parts.push(caveat);
  return cap(parts.join('; '));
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
  return `Il fatto è collegato a: ${list.map((x) => x.title).join('; ')}.`;
}

/**
 * Dati dei moduli che il sito riporta nell'indirizzo della pagina (es. ?dataNascita=…&targa=…): ogni strumento che legge
 * l'indirizzo li riceve. Se è così per i fornitori del fatto, lo si dice come causa comune; chi li riceve per altra via
 * (es. registrazione della sessione) resta nominato a parte.
 */
function urlCause(fs: Finding[]): string {
  const pii = fs.filter((f) => f.ruleId === 'dati-personali-a-terzi');
  if (!pii.length) return '';
  const viaUrl = (f: Finding) => {
    const keys = [f.pageUrl, ...(f.parts ?? []).map((p) => p.pageUrl)].flatMap((u) => {
      try {
        return u ? [...new URL(u).searchParams.keys()] : [];
      } catch {
        return [];
      }
    });
    const text = `${f.details.join(' ')} ${(f.parts ?? []).flatMap((p) => p.details).join(' ')}`;
    return [...new Set(keys.filter((k) => text.includes(`"${k}"`)))];
  };
  const withUrl = pii.filter((f) => viaUrl(f).length);
  if (!withUrl.length) return '';
  const params = [...new Set(withUrl.flatMap(viaUrl))];
  const who = [...new Set(withUrl.flatMap((f) => (f.subjects ?? []).slice(0, 1)))];
  const others = [...new Set(pii.filter((f) => !withUrl.includes(f)).flatMap((f) => (f.subjects ?? []).slice(0, 1)))];
  return ` Il sito riporta i dati inseriti nel modulo nell'indirizzo della pagina (${params.map((p) => `parametro «${p}»`).join(', ')}): ogni strumento che legge l'indirizzo della pagina li riceve. È la causa comune per ${who.length ? listIt(who) : 'i fornitori indicati'}${others.length ? `; ${listIt(others)} li ${others.length === 1 ? 'riceve' : 'ricevono'} per un'altra via (vedi le schede)` : ''}.`;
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
    for (const site of sites) for (const s of momentSessions(sessions, site, m.id)) for (const [v, a] of activity(s, m.id)) vendors.set(v, new Set([...(vendors.get(v) ?? []), ...a.tools]));
  // chi riceve solo ping di Consent Mode negati non è attivo, ma ha una riga: la sua scheda dice che riceve dati
  for (const s of sessions)
    for (const r of s.requests) {
      if (!r.tracker || !isConsentModeDeniedPing(r)) continue;
      const v = companyKey(requestVendor(r));
      if (!vendors.has(v)) vendors.set(v, new Set([requestVendor(r)]));
    }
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

  // 4. Fatti principali: i punti della sintesi per causa, con lo stesso schema
  // tutti i punti della sintesi, per esteso: il rapporto è completo, nessun fatto resta fuori dalla Parte A
  const items = summaryItems(i.findings);
  const fatti: Fact[] = items.map((it, k) => {
    // solo le sezioni dei momenti del fatto: la scheda di un fornitore può contenerne di altri momenti
    // solo i rilievi scelti per il punto: non le altre sezioni (strumenti, momenti) della scheda che li contiene
    const flat = it.parts.filter((p) => momentsOf([p]).every((m) => it.moments.includes(m)));
    // "arrivo senza scelta" (scenario) e "prima della scelta" (regola) sono lo stesso momento: si dice una volta
    const moments = it.moments
      .filter((m) => !/confronto tra tutte/.test(m))
      .filter((m) => !(m === 'arrivo senza scelta' && it.moments.includes('prima della scelta')))
      .map((m) => (m === 'arrivo senza scelta' ? "all'arrivo sul sito, senza alcuna scelta" : m));
    // gli strumenti già nominati nel titolo non si ripetono; gli altri si aggiungono, così titolo e testo dicono lo stesso
    const extra = [...new Set(flat.flatMap((p) => (p.subjects ?? []).slice(0, 1)).map(vendorKey))].filter((t) => !it.title.includes(t));
    // il titolo non cita il sito se il fatto riguarda più siti (lo dice "Si osserva…")
    // un titolo per sito («5 elementi… (www.x.it); 6 elementi… (app.x.it)») tiene tutti i siti: senza l'ultimo il secondo
    // numero non direbbe più di quale sito è
    const hostRe = it.hosts.map((h) => h.replace(/\./g, '\\.')).join('|');
    const perHost = (it.title.match(new RegExp(` \\((${hostRe})\\)`, 'g')) ?? []).length > 1;
    const title = plain(it.hosts.length > 1 && !perHost ? it.title.replace(new RegExp(` \\((${hostRe})\\)$`), '') : it.title);
    return {
      n: k + 1,
      title,
      what: `Si osserva ${moments.length ? listIt(moments) : 'nel confronto tra tutte le sessioni'}, su ${listIt(it.hosts)}.${extra.length ? ` ${extra.length === 1 ? 'Altro strumento interessato' : 'Altri strumenti interessati'}: ${listIt(extra)}.` : ''}${urlCause(flat)}`,
      why: normsText(flat),
      solidity: solidityText(flat),
      solidityItems: solidityItems(flat),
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
  const discrepanze = discAll;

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

  return { scenari, matrice: { moments: MOMENTS.map((m) => ({ id: m.id, label: m.label })), rows }, fatti, limiti, discrepanze };
}
