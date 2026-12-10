import type { Finding } from '../types.js';
import { momentWords } from './repeats.js';
import { hostOf as host } from '../util/domains.js';

/**
 * Triage della revisione: per ogni scheda, se il tool può confermarla da solo o se va guardata, con il motivo.
 * I criteri sono solo sui dati (ripetibilità, cautele sulla prova, regole che riconoscono valori o forme): mai una
 * valutazione. Una scheda confermata automaticamente resta modificabile e nel rapporto rivisto è distinta da quelle
 * confermate da una persona.
 */
export interface Triage {
  verifica: 'automatica' | 'da guardare';
  motivo: string;
}

/** Prefisso della nota delle schede confermate dal tool: distingue la conferma automatica da quella di una persona. */
export const AUTO_NOTE = 'Confermato automaticamente';

/** Regole in cui il tool riconosce un valore o una forma che va controllato a vista, anche se ripetuto. */
const LOOK: Record<string, string> = {
  'dati-personali-a-terzi': 'dato personale riconosciuto automaticamente in una richiesta: controllare nelle prove che sia un dato reale e non un valore tecnico',
  'cookie-dati-personali': 'dato personale riconosciuto automaticamente nel valore di un cookie o di una chiave di storage: controllare nelle prove',
  'elementi-non-classificati': 'elementi senza categoria nelle fonti: la natura (tecnica o di tracciamento) va stabilita a mano',
  'evidenza-asimmetrica': 'confronto della forma dei comandi del banner: guardare lo screenshot',
};

export function triage(f: Finding): Triage {
  const parts = f.parts?.length ? f.parts : [f];
  const multi = parts.length > 1;
  // motivo → dove (strumento, momento, sito): in una scheda per fornitore si dice quale sezione guardare
  const reasons = new Map<string, string[]>();
  const add = (r: string, where?: string) => {
    const w = reasons.get(r) ?? [];
    if (where && !w.includes(where)) w.push(where);
    reasons.set(r, w);
  };
  for (const p of parts) {
    const tool = p.subjects?.[0];
    const at = (site?: string) => (multi ? [tool, momentWords(p), site].filter(Boolean).join(', ') : site && (p.repeats?.perSite?.length ?? 0) > 1 ? site : undefined);
    if (LOOK[p.ruleId]) add(LOOK[p.ruleId], at());
    const r = p.repeats;
    if (!r) {
      add('ripetibilità non determinata (una sola esecuzione)', at());
      continue;
    }
    for (const x of r.perSite?.length ? r.perSite : [{ ...r, host: host(p.site) }]) {
      if (x.manual) add('osservato solo nella navigazione manuale: per confermarlo va ripetuta la navigazione', at(x.host));
      else if (x.of <= 1) add('ripetibilità non determinata (una sola esecuzione)', at(x.host));
      else if (x.seen < x.of) add(`osservato solo in alcune ripetizioni (${x.seen} su ${x.of})`, at(x.host));
    }
    if (p.evidenceCaveat) add(`prova con una cautela: ${p.evidenceCaveat}`, at());
  }
  if (reasons.size) return { verifica: 'da guardare', motivo: [...reasons].map(([r, w]) => (w.length ? `${r} (${w.join('; ')})` : r)).join('; ') };
  const of = Math.max(...parts.map((p) => p.repeats?.of ?? 0));
  return { verifica: 'automatica', motivo: `osservato in tutte le ${of} ripetizioni automatiche, senza cautele sulla prova` };
}
