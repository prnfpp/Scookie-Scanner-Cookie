import type { Finding, Repeats, SessionResult } from '../types.js';
import { LEVEL_RANK, maxLevel, repeatsFor, RULE_MOMENT, type EvidenceLevel } from '../rules/helpers.js';

const hostOf = (s: string) => {
  try {
    return new URL(s).hostname;
  } catch {
    return s;
  }
};

/**
 * Ripetibilità dei rilievi di tracciamento (prima della scelta, dopo il rifiuto, la X, la revoca, la scelta per
 * categoria) calcolata con repeatsFor, la stessa funzione della Mappa: per sito, al livello di prova del rilievo su
 * quel sito. Una ripetizione conta solo se vi compare quel livello; un livello visto solo nelle sessioni manuali è
 * "manuale", con l'indicazione di ciò che si vede nelle ripetizioni automatiche. Gli altri rilievi non cambiano.
 */
export function applyTrackingRepeats(findings: Finding[], sessions: SessionResult[], repetitions: number): void {
  for (const f of findings) {
    const moment = RULE_MOMENT[f.ruleId];
    const tool = f.subjects?.[0];
    if (!moment || !tool || !f.evidenceLevel) continue;
    const residual = (f.key ?? '').includes('|residui|');
    const perSite = [...new Set(f.sites)].map((site): Repeats & { host: string } => {
      const host = hostOf(site);
      const any = repeatsFor(sessions, site, tool, moment, { repetitions, residual });
      const seenLevel = maxLevel(any.autoLevel, any.manualLevel);
      // il livello del rilievo è il più forte tra i siti: su questo sito vale quello osservato, se più debole
      const level: EvidenceLevel = seenLevel && LEVEL_RANK[seenLevel] < LEVEL_RANK[f.evidenceLevel!] ? seenLevel : f.evidenceLevel!;
      const r = repeatsFor(sessions, site, tool, moment, { atLeast: level, repetitions, residual });
      const cm = r.consentModeOnly ? { consentModeOnly: true } : {};
      if (r.manualOnly) return { host, seen: 1, of: 1, manual: true, level, ...cm, ...(r.autoLevel && r.of ? { auto: { level: r.autoLevel, seen: r.autoSeen, of: r.of } } : {}) };
      // identificativo meno ripetuto dei dati inviati: si dicono entrambi (es. cookie 1/3, invii Consent Mode 3/3)
      const also = level === 'identificativo' && r.dataSeen > r.seen ? { also: { level: 'raccolta' as const, seen: r.dataSeen, of: r.of, ...(r.dataConsentModeOnly ? { consentModeOnly: true } : {}) } } : {};
      return { host, seen: r.seen, of: Math.max(1, r.of), ...(r.seenIn.length ? { in: r.seenIn } : {}), level, ...cm, ...also };
    });
    const best = [...perSite].filter((p) => !p.manual).sort((a, b) => b.seen / b.of - a.seen / a.of)[0];
    const cm = perSite.every((p) => p.consentModeOnly) ? { consentModeOnly: true } : {};
    f.repeats = best ? { seen: best.seen, of: best.of, ...(best.in ? { in: best.in } : {}), level: f.evidenceLevel, ...cm, perSite } : { seen: 1, of: 1, manual: true, level: f.evidenceLevel, ...cm, perSite };
  }
}

/** Livello di prova in parole: forma breve (osservato, solidità) e per esteso (schede). */
export function levelWords(level: EvidenceLevel | undefined, consentModeOnly?: boolean): string {
  if (level === 'identificativo') return 'identificativi';
  if (level === 'raccolta') return consentModeOnly ? 'dati inviati senza cookie pubblicitari (Consent Mode)' : 'dati inviati';
  if (level === 'risorsa') return 'solo risorse scaricate';
  return '';
}

/** Cosa si vede nelle ripetizioni automatiche quando il livello dichiarato è solo nella sessione manuale. */
const autoNote = (r: Repeats, long: boolean) =>
  r.auto ? (long ? `; nelle ripetizioni automatiche si osservano ${levelWords(r.auto.level)} (${r.auto.seen} su ${r.auto.of})` : ` (in automatico: ${levelWords(r.auto.level)}, ${r.auto.seen} su ${r.auto.of})`) : '';

/** Dati inviati più ripetuti dell'identificativo, detti accanto. */
const alsoNote = (r: Repeats, long: boolean) =>
  r.also ? (long ? `; ${levelWords(r.also.level, r.also.consentModeOnly)} in ${r.also.seen} su ${r.also.of}` : `; ${levelWords(r.also.level, r.also.consentModeOnly)} ${r.also.seen} su ${r.also.of}`) : '';
const one = (r: Repeats) =>
  r.manual ? `sessione manuale singola, non ripetuta${autoNote(r, true)}` : r.of > 1 ? `osservato in ${r.seen} su ${r.of} esecuzioni${r.also ? ' (identificativi)' : ''}${alsoNote(r, true)}` : 'sessione automatica';
/** I siti dicono livelli di prova diversi (es. identificativo su uno, solo dati inviati sull'altro). */
const levelsDiffer = (sites: Repeats[]) => new Set(sites.map((p) => `${p.level ?? ''}|${p.consentModeOnly ?? ''}`)).size > 1;
const withLevel = (p: Repeats, text: string, on: boolean) => (on && p.level ? `${text}, ${levelWords(p.level, p.consentModeOnly)}` : text);

/** Ripetibilità per esteso; per sito se i siti della scheda differiscono (es. ripetuto su uno, manuale su un altro). */
export function repeatsText(r: NonNullable<Finding['repeats']>): string {
  const sites = r.perSite ?? [];
  const lv = levelsDiffer(sites);
  const labels = new Set(sites.map((p) => withLevel(p, one(p), lv)));
  if (sites.length > 1 && labels.size > 1) return `${sites.map((p) => `${p.host}: ${withLevel(p, one(p), lv)}`).join('; ')}.`;
  if (r.manual) return `Sessione manuale singola, non ripetuta: il fatto non è stato osservato nelle sessioni automatiche${autoNote(sites[0] ?? r, true)}.`;
  const also = (sites.length ? sites : [r]).find((p) => p.also);
  return `Osservato in ${r.seen} su ${r.of} esecuzioni di ciascuno scenario${also ? ` (identificativi)${alsoNote(also, true)}` : ''}.`;
}

/** Versione breve, per la sintesi e i CSV. */
export function repeatsShort(r: NonNullable<Finding['repeats']>): string {
  const sites = r.perSite ?? [];
  const lv = levelsDiffer(sites);
  const short = (p: Repeats) => withLevel(p, p.manual ? `manuale singola${autoNote(p, false)}` : p.of > 1 ? `${p.seen} su ${p.of}${p.also ? ` identificativi${alsoNote(p, false)}` : ''}` : 'automatica', lv);
  // livelli diversi tra i siti: la virgola è già nel testo di ciascun sito, i siti si separano con « / »
  if (sites.length > 1 && new Set(sites.map(short)).size > 1) return sites.map((p) => `${p.host.split('.')[0]}: ${short(p)}`).join(lv ? ' / ' : ', ');
  // siti uguali: vale quello di un sito (con l'eventuale ripetibilità dei dati inviati, che la scheda non riporta)
  return sites.length ? short(sites[0]) : short(r);
}

/** Momento di un rilievo di tracciamento, in parole, per l'osservato delle schede per fornitore. */
const MOMENT_WORDS: Record<string, string> = {
  prima: 'prima della scelta',
  rifiuta: 'dopo il rifiuto',
  chiudi: 'dopo la chiusura con la X',
  personalizza: 'con il consenso alle sole statistiche',
  accetta: "dopo l'accettazione",
  revoca: 'dopo la revoca',
};
export const momentWords = (f: Finding) => (f.noBanner && RULE_MOMENT[f.ruleId] === 'prima' ? 'in assenza di banner' : (MOMENT_WORDS[RULE_MOMENT[f.ruleId] ?? ''] ?? f.ruleTitle));

/**
 * Colonna "osservato" di una scheda. Una scheda per fornitore riunisce momenti e strumenti con ripetibilità diverse:
 * se non coincidono si dice momento per momento (e strumento per strumento), mai un "3 su 3" unico che non vale per tutti.
 */
export function findingRepeatsShort(f: Finding): string {
  if (!f.parts?.length) return f.repeats ? repeatsShort(f.repeats) : '';
  const parts = f.parts.filter((p) => p.repeats);
  const shorts = parts.map((p) => repeatsShort(p.repeats!));
  if (new Set(shorts).size <= 1) return shorts[0] ?? '';
  const multiTool = new Set(parts.map((p) => p.subjects?.[0])).size > 1;
  const byMoment = new Map<string, Map<string, string[]>>();
  parts.forEach((p, i) => {
    const m = byMoment.get(momentWords(p)) ?? new Map<string, string[]>();
    m.set(shorts[i], [...new Set([...(m.get(shorts[i]) ?? []), p.subjects?.[0] ?? ''])]);
    byMoment.set(momentWords(p), m);
  });
  return [...byMoment]
    .map(([moment, m]) => `${moment}: ${[...m].map(([sh, tools]) => (multiTool && m.size > 1 ? `${tools.join(', ')} ${sh}` : sh)).join('; ')}`)
    .join(' · ');
}

/** Ripetibilità più bassa tra le sezioni di una scheda per fornitore (manuale prima di tutto). */
export function lowestRepeats(parts: Finding[]): Finding['repeats'] {
  const rs = parts.map((p) => p.repeats).filter((r): r is NonNullable<Finding['repeats']> => !!r);
  return [...rs].sort((a, b) => (a.manual ? -1 : a.seen / a.of) - (b.manual ? -1 : b.seen / b.of))[0];
}
