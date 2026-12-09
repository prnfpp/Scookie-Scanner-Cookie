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
      return { host, seen: r.seen, of: Math.max(1, r.of), level, ...cm };
    });
    const best = [...perSite].filter((p) => !p.manual).sort((a, b) => b.seen / b.of - a.seen / a.of)[0];
    const cm = perSite.every((p) => p.consentModeOnly) ? { consentModeOnly: true } : {};
    f.repeats = best ? { seen: best.seen, of: best.of, level: f.evidenceLevel, ...cm, perSite } : { seen: 1, of: 1, manual: true, level: f.evidenceLevel, ...cm, perSite };
  }
}

const one = (r: Repeats) => (r.manual ? 'sessione manuale singola, non ripetuta' : r.of > 1 ? `osservato in ${r.seen} su ${r.of} esecuzioni` : 'sessione automatica');

/** Ripetibilità per esteso; per sito se i siti della scheda differiscono (es. ripetuto su uno, manuale su un altro). */
export function repeatsText(r: NonNullable<Finding['repeats']>): string {
  const sites = r.perSite ?? [];
  const labels = new Set(sites.map(one));
  if (sites.length > 1 && labels.size > 1) return `${sites.map((p) => `${p.host}: ${one(p)}`).join('; ')}.`;
  if (r.manual) return 'Sessione manuale singola, non ripetuta: il fatto non è stato osservato nelle sessioni automatiche.';
  return `Osservato in ${r.seen} su ${r.of} esecuzioni di ciascuno scenario.`;
}

/** Versione breve, per la sintesi e i CSV. */
export function repeatsShort(r: NonNullable<Finding['repeats']>): string {
  const sites = r.perSite ?? [];
  const short = (p: Repeats) => (p.manual ? 'manuale singola' : p.of > 1 ? `${p.seen} su ${p.of}` : 'automatica');
  if (sites.length > 1 && new Set(sites.map(short)).size > 1) return sites.map((p) => `${p.host.split('.')[0]}: ${short(p)}`).join(', ');
  return short(r);
}
