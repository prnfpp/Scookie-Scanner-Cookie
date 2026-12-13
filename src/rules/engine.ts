import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import type { Finding, NormRef, Severity } from '../types.js';
import { registrableDomain } from '../util/domains.js';
import { RULES } from './index.js';
import { expandFindings } from '../report/parts.js';
import type { RuleContext } from './types.js';

export const DEFAULT_NORMS_FILE = fileURLToPath(new URL('../../../config/norme.yaml', import.meta.url));

interface NormsFile {
  norme: Record<string, { titolo: string; riferimento: string; url?: string }>;
  /** Per regola: norme, gravità e gravità dei casi particolari (es. primaParteSenzaCookie: { gravita }). */
  regole?: Record<string, { norme?: string[]; gravita?: Severity } & Record<string, unknown>>;
}

export interface NormsTable {
  path: string;
  file: NormsFile;
}

export function loadNorms(path = DEFAULT_NORMS_FILE): NormsTable {
  const file = parse(readFileSync(path, 'utf8')) as NormsFile;
  if (!file?.norme) throw new Error(`File norme non valido: ${path}`);
  return { path, file };
}

const ORDER: Severity[] = ['alta', 'media', 'bassa', 'informativa'];
const STRENGTH = ['', 'risorsa', 'raccolta', 'identificativo'];

/** `merge: false`: schede per singolo sito, senza raggruppare tra sottodomini (per contare la ripetibilità per sito). */
export function evaluateRules(ctx: RuleContext, norms: NormsTable, opts: { merge?: boolean } = {}): Finding[] {
  const all: Omit<Finding, 'id'>[] = [];
  for (const rule of RULES) {
    const override = norms.file.regole?.[rule.id];
    const toRefs = (keys: string[]): NormRef[] =>
      keys.map((k) => {
        const n = norms.file.norme[k];
        return n ? { key: k, title: n.titolo, reference: n.riferimento, url: n.url } : { key: k, title: k, reference: `(norma "${k}" non presente nella tabella)` };
      });
    const refs = toRefs(override?.norme ?? rule.defaultNorms);
    for (const raw of rule.evaluate(ctx)) {
      // caso particolare con norme proprie (tabella: regole.<regola>.<caso>.norme; altrimenti quelle del codice)
      const vKeys = raw.severityVariant ? (variantNorms(override, raw.severityVariant) ?? rule.variantNorms?.[raw.severityVariant]) : undefined;
      all.push({
        ruleId: rule.id,
        ruleTitle: raw.title ?? rule.title,
        // la gravità del caso specifico (es. "informativa") prevale; altrimenti quella della tabella o della regola
        severity: raw.severity ?? variantSeverity(override, raw.severityVariant) ?? override?.gravita ?? rule.defaultSeverity,
        site: raw.site,
        scenario: raw.scenario,
        pageUrl: raw.pageUrl,
        ...tidy(raw.description, raw.details),
        evidence: raw.evidence,
        requestExcerpt: raw.requestExcerpt,
        evidenceLevel: raw.evidenceLevel,
        ...(raw.evidenceExtra ? { evidenceExtra: raw.evidenceExtra } : {}),
        ...(raw.evidenceCaveat ? { evidenceCaveat: raw.evidenceCaveat } : {}),
        headline: raw.headline?.replace(/\s+/g, ' ').trim(),
        ...(raw.subjects?.length ? { subjects: raw.subjects } : {}),
        sites: [raw.site],
        key: raw.groupKey
          ? `${rule.id}|${raw.groupKey}|${registrableDomain(shortHost(raw.site))}`
          : `${rule.id}|${shortHost(raw.site)}|${raw.scenario ?? ''}|${raw.headline ?? raw.description.slice(0, 160)}`,
        norms: vKeys ? toRefs(vKeys) : refs,
        groupKey: raw.groupKey,
        ...(raw.noBanner ? { noBanner: true } : {}),
        ...(raw.unverifiable?.length ? { unverifiable: raw.unverifiable } : {}),
        ...(raw.subjectNote ? { subjectNote: raw.subjectNote } : {}),
        ...(raw.sessionIds?.length ? { sessionIds: raw.sessionIds } : {}),
      } as Omit<Finding, 'id'> & { groupKey?: string });
    }
  }
  const merged = opts.merge === false ? all.map(({ groupKey: _g, ...f }: Omit<Finding, 'id'> & { groupKey?: string }) => f) : mergeAcrossSites(all as (Omit<Finding, 'id'> & { groupKey?: string })[]);
  merged.sort((a, b) => ORDER.indexOf(a.severity) - ORDER.indexOf(b.severity) || a.site.localeCompare(b.site));
  return merged.map((f, i) => ({ id: `R-${String(i + 1).padStart(3, '0')}`, ...f }));
}

/** Gravità di un caso particolare della regola nella tabella delle norme (regole.<regola>.<caso>.gravita). */
function variantSeverity(override: NormsFile['regole'] extends Record<string, infer V> | undefined ? V | undefined : never, variant: string | undefined): Severity | undefined {
  if (!variant || !override) return undefined;
  const v = override[variant] as { gravita?: Severity } | undefined;
  return v && typeof v === 'object' && ORDER.includes(v.gravita as Severity) ? v.gravita : undefined;
}

/** Norme di un caso particolare della regola nella tabella delle norme (regole.<regola>.<caso>.norme). */
function variantNorms(override: NormsFile['regole'] extends Record<string, infer V> | undefined ? V | undefined : never, variant: string): string[] | undefined {
  const v = override?.[variant] as { norme?: unknown } | undefined;
  return v && typeof v === 'object' && Array.isArray(v.norme) ? (v.norme as string[]) : undefined;
}

const REF = /\{\{rilievi:([a-z0-9-]+):([^}:]*)(?::([a-z-]+))?\}\}/g;

/**
 * Rimandi tra rilievi (`refTo` nelle regole): "vedi R-004, R-007", o il titolo della regola se non ce ne sono.
 * Da applicare dopo la numerazione definitiva dei rilievi.
 */
export function resolveRefs(list: Finding[]): Finding[] {
  // i rilievi contenuti nelle schede per fornitore si cercano con il numero della scheda
  const pool = expandFindings(list);
  /** `f`: il rilievo che contiene il rimando; `self`: il numero della scheda in cui compare. */
  const fix = (f: Finding, self: string, t: string) =>
    t.replace(REF, (_m, rule: string, subject: string, category?: string) => {
      const same = pool.filter((x) => x.ruleId === rule && (x.subjects ?? []).includes(subject) && x.sites.some((s) => f.sites.includes(s)));
      // con la categoria, solo i rilievi di quella categoria (la chiave dei rilievi dopo la scelta è fornitore|categoria)
      const byCat = category ? same.filter((x) => (x.key ?? '').includes(`|${subject}|${category}|`)) : same;
      const all = [...new Set((byCat.length ? byCat : same).map((x) => x.id))];
      const ids = all.filter((id) => id !== self);
      if (ids.length) return `vedi ${ids.join(', ')}`;
      // il rilievo citato è un'altra sezione della stessa scheda per fornitore
      if (all.length) return 'vedi le altre sezioni di questa scheda';
      return `vedi le schede "${RULES.find((r) => r.id === rule)?.title ?? rule}"`;
    });
  const fixAll = (f: Finding, self: string): Finding => ({
    ...f,
    description: fix(f, self, f.description),
    details: f.details.map((d) => fix(f, self, d)),
    ...(f.headline ? { headline: fix(f, self, f.headline) } : {}),
    ...(f.evidenceCaveat ? { evidenceCaveat: fix(f, self, f.evidenceCaveat) } : {}),
  });
  return list.map((f) => ({ ...fixAll(f, f.id), ...(f.parts ? { parts: f.parts.map((p) => fixAll(p, f.id)) } : {}) }));
}

/**
 * Testi delle schede: spazi e a capo copiati dalle pagine (es. "Impostazioni Cookie   🍪") ridotti a uno spazio;
 * i tentativi falliti prima della scelta riuscita, "(tentativi precedenti: …)", spostati dalla descrizione ai dettagli,
 * dove non spezzano la frase con parentesi annidate.
 */
export function tidy(description: string, details: string[]): { description: string; details: string[] } {
  // lo spazio prima della punteggiatura si toglie, ma non davanti a un punto che inizia un nome
  // (".youtube.com", ".cmplz-manage-consent")
  const clean = (t: string) => t.replace(/\s+/g, ' ').replace(/\s+([,;:)]|\.(?![\w-]))/g, '$1').trim();
  let text = clean(description);
  const moved: string[] = [];
  for (;;) {
    const i = text.indexOf(' (tentativi precedenti: ');
    if (i < 0) break;
    let depth = 0;
    let end = -1;
    for (let k = i + 1; k < text.length; k++) {
      if (text[k] === '(') depth++;
      else if (text[k] === ')' && --depth === 0) {
        end = k;
        break;
      }
    }
    if (end < 0) break;
    moved.push(`Tentativi prima della scelta riuscita: ${text.slice(i + ' (tentativi precedenti: '.length, end)}`);
    text = text.slice(0, i) + text.slice(end + 1);
  }
  return { description: text, details: [...details.map(clean), ...[...new Set(moved)]] };
}

const shortHost = (site: string) => {
  try {
    return new URL(site).hostname;
  } catch {
    return site;
  }
};

/**
 * Unisce le schede della stessa regola e con la stessa chiave osservate su più siti dello stesso dominio
 * (es. la stessa configurazione OneTrust su www, app e area candidati): una scheda sola con l'elenco dei siti
 * e, per ogni sito, i suoi dettagli. La descrizione resta quella del primo sito, con il rimando agli altri.
 */
function mergeAcrossSites(list: (Omit<Finding, 'id'> & { groupKey?: string })[]): Omit<Finding, 'id'>[] {
  const out: Omit<Finding, 'id'>[] = [];
  const groups = new Map<string, (Omit<Finding, 'id'> & { groupKey?: string })[]>();
  for (const f of list) {
    if (!f.groupKey) {
      const { groupKey: _g, ...rest } = f;
      out.push(rest);
      continue;
    }
    const k = `${f.ruleId}|${f.groupKey}|${registrableDomain(shortHost(f.site))}`;
    groups.set(k, [...(groups.get(k) ?? []), f]);
  }
  for (const g0 of groups.values()) {
    // la scheda prende titolo e descrizione dal caso con la prova più forte (es. cookie scritto, non solo script)
    const g = [...g0].sort((a, b) => STRENGTH.indexOf(b.evidenceLevel ?? '') - STRENGTH.indexOf(a.evidenceLevel ?? ''));
    const { groupKey: _g, ...first } = g[0];
    if (g.length === 1) {
      out.push(first);
      continue;
    }
    // lo stesso fatto può arrivare più volte dallo stesso sito (ripetizioni, navigazione manuale): un blocco per sito
    const sites = [...new Set(g.flatMap((f) => f.sites))];
    const hosts = [...new Set(sites.map(shortHost))];
    const byHost = new Map<string, string[][]>();
    for (const f of g) byHost.set(shortHost(f.site), [...(byHost.get(shortHost(f.site)) ?? []), f.details]);
    const multi = hosts.length > 1;
    // Il testo della scheda deve descrivere tutti i siti: se i numeri citati cambiano da un sito all'altro (conteggi
    // di elementi, di richieste…), la descrizione del primo sito non vale per gli altri e si scrive una per sito.
    const perHost = hosts.map((h) => ({ host: h, f: g.find((x) => shortHost(x.site) === h)! }));
    const numbersDiffer = (text: (f: Omit<Finding, 'id'>) => string | undefined) =>
      multi && new Set(perHost.map(({ f }) => (text(f)?.match(/\d+/g) ?? []).join(','))).size > 1;
    // descrizioni diverse (non solo nei numeri: es. un comando che su un sito funziona e sull'altro no) si scrivono per sito;
    // i nomi degli host non contano come differenza
    const withoutHosts = (t: string) => hosts.reduce((acc, h) => acc.split(h).join('·'), t);
    const describePerHost = numbersDiffer((f) => f.description) || (multi && new Set(perHost.map(({ f }) => withoutHosts(f.description))).size > 1);
    // il titolo breve si confronta solo tra i siti che ne hanno uno (un sito senza titolo non "cambia i numeri")
    const withHeadline = perHost.filter(({ f }) => f.headline);
    const headlinePerHost = withHeadline.length > 1 && new Set(withHeadline.map(({ f }) => (f.headline?.match(/\d+/g) ?? []).join(','))).size > 1;
    out.push({
      ...first,
      site: multi ? `${registrableDomain(hosts[0])} (${hosts.join(', ')})` : first.site,
      sites,
      severity: ORDER[Math.min(...g.map((f) => ORDER.indexOf(f.severity)))],
      // un testo uguale per tutti i siti (che li nomina già tutti) resta com'è
      description: !multi || (new Set(perHost.map(({ f }) => f.description)).size === 1 && hosts.every((h) => first.description.includes(h)))
        ? first.description
        : describePerHost
          ? perHost.map(({ host, f }) => `${host}: ${f.description}`).join(' ')
          : `${first.description} Lo stesso si osserva anche su: ${hosts.slice(1).join(', ')}.`,
      // dettagli per sito; i siti senza dettagli non producono intestazioni vuote
      details: hosts.flatMap((h) => {
        const lines = mergeDetails(byHost.get(h) ?? []);
        if (!lines.length) return [];
        return multi ? [`— ${h}:`, ...lines.map((d) => `   ${d}`)] : lines;
      }),
      evidence: g.slice(0, 3).flatMap((f) => f.evidence),
      subjects: [...new Set(g.flatMap((f) => f.subjects ?? []))],
      // sessioni indicate solo se ogni sito le indica (altrimenti valgono tutte quelle dei siti)
      sessionIds: g.every((f) => f.sessionIds?.length) ? [...new Set(g.flatMap((f) => f.sessionIds ?? []))] : undefined,
      headline:
        first.headline && multi
          ? headlinePerHost
            ? perHost.filter(({ f }) => f.headline).map(({ host, f }) => `${f.headline} (${host})`).join('; ')
            : `${withHeadline[0]?.f.headline ?? first.headline} (${withHeadline.map(({ host }) => host).join(', ')})`
          : first.headline,
    });
  }
  return out;
}

/** Righe che descrivono un esempio: dello stesso sito basta il primo. */
const FIRST_ONLY = ['Richiesta di esempio', 'Metodo di interazione', 'Consenso Google dichiarato nella richiesta di esempio', 'Segnali di consenso Google nelle richieste'];

/**
 * Unisce i dettagli di più schede dello stesso sito: elenchi di pagine uniti, esempi presi una volta,
 * righe identiche una volta sola.
 */
export function mergeDetails(groups: string[][]): string[] {
  const out: string[] = [];
  const lists = new Map<string, { index: number; items: string[] }>();
  const seen = new Set<string>();
  for (const lines of groups) {
    for (const line of lines) {
      const m = /^(Pagine[^:]*): (.*)$/.exec(line);
      if (m) {
        const l = lists.get(m[1]);
        const items = m[2].split(', ');
        if (l) {
          for (const it of items) if (!l.items.includes(it)) l.items.push(it);
        } else {
          lists.set(m[1], { index: out.length, items });
          out.push(line);
        }
        continue;
      }
      const prefix = FIRST_ONLY.find((p) => line.startsWith(`${p}:`));
      const key = prefix ?? line;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(line);
    }
  }
  for (const [name, l] of lists) out[l.index] = `${name}: ${l.items.join(', ')}`;
  return out;
}
