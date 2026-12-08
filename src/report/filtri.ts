import type { Finding, SessionResult, Severity } from '../types.js';
import { audienceOf, type Audience } from './quadro.js';
import { scenarioToReproduce } from './schede.js';
import { companyKey } from './summary.js';

/**
 * Le dimensioni con cui si filtrano le schede nell'HTML interattivo. Una sola funzione per tutti i formati:
 * le stesse etichette stanno in dati.json (campo "filtri") e negli attributi data-* del rapporto.
 */
export interface Facet {
  sites: string[];
  companies: string[];
  scenarios: string[];
  severity: Severity;
  audience: Audience[];
}

const hostOf = (s: string) => {
  try {
    return new URL(s).hostname;
  } catch {
    return s;
  }
};

/** Aziende viste nel traffico e nei cookie: i "soggetti" di un rilievo che non sono aziende (es. un momento) restano fuori dal filtro. */
export function knownCompanies(sessions: SessionResult[]): Set<string> {
  const out = new Set<string>();
  for (const s of sessions) {
    for (const r of s.requests) if (r.tracker?.company) out.add(companyKey(r.tracker.company));
    for (const c of s.cookies) if (c.classification?.platform) out.add(companyKey(c.classification.platform));
  }
  return out;
}

export function facetsOf(f: Finding, known?: Set<string>): Facet {
  const flat = f.parts?.length ? f.parts : [f];
  const u = (xs: (string | null | undefined)[]) => [...new Set(xs.filter((x): x is string => !!x))];
  return {
    sites: u(flat.flatMap((p) => (p.sites?.length ? p.sites : [p.site]).map(hostOf))),
    companies: u((f.parts?.length ? (f.subjects ?? []).slice(0, 1) : (f.subjects ?? []).filter((x) => !known || known.has(companyKey(x)))).map(companyKey)),
    // lo scenario è quello del momento descritto (come in "Come riprodurlo"), non quello della sessione in cui è stato visto
    scenarios: u(flat.map((p) => scenarioToReproduce(p))),
    severity: f.severity,
    audience: audienceOf(flat),
  };
}

export function buildFilters(findings: Finding[], sessions: SessionResult[]): Record<string, Facet> {
  const known = knownCompanies(sessions);
  return Object.fromEntries(findings.map((f) => [f.id, facetsOf(f, known)]));
}

/** Valore di un filtro come parola unica (separatore: spazio) usabile in un attributo data-*. */
export const token = (v: string) => v.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'n-d';
export const tokens = (vs: string[]) => vs.map(token).join(' ');

const MOMENT_OF: Record<string, string> = { 'nessuna-azione': 'prima', rifiuta: 'rifiuta', accetta: 'accetta', revoca: 'revoca' };

/**
 * Scheda a cui porta una cella della mappa: quella dell'azienda in quel momento (la più grave, le schede sono già in
 * ordine di priorità); altrimenti la scheda riunita dell'azienda; altrimenti nessuna.
 */
export function cellCards(findings: Finding[], known: Set<string>): (vendor: string, momentId: string) => string | undefined {
  const byMoment = new Map<string, string>();
  for (const f of findings) {
    for (const p of f.parts?.length ? f.parts : [f]) {
      const mo = MOMENT_OF[scenarioToReproduce(p) ?? ''];
      const subs = f.parts?.length ? (f.subjects ?? []).slice(0, 1) : (f.subjects ?? []).filter((x) => known.has(companyKey(x)));
      for (const sub of subs) if (mo && !byMoment.has(`${companyKey(sub)}|${mo}`)) byMoment.set(`${companyKey(sub)}|${mo}`, f.id);
    }
  }
  const consolidated = new Map(findings.filter((f) => f.parts?.length && f.subjects?.[0]).map((f) => [companyKey(f.subjects![0]), f.id]));
  return (vendor, momentId) => byMoment.get(`${vendor}|${momentId}`) ?? consolidated.get(vendor);
}
