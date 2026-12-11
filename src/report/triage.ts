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
  /** Ripetizioni automatiche in cui il fatto si è osservato (tutte), per le schede a verifica automatica. */
  ripetizioni?: number;
}

/**
 * Nota delle schede confermate dal tool: dice il fatto (ripetuto in tutte le ripetizioni), non "confermato", che chi
 * legge intende come verificato da una persona. Distingue la conferma automatica da quella di una persona.
 */
export const autoNote = (of: number) => `Ripetuto in ${of} ripetizioni su ${of}, senza cautele sulla prova`;
/** Prefisso delle note automatiche delle versioni precedenti, ancora riconosciuto nei revisione.csv già compilati. */
const LEGACY_AUTO_NOTE = 'Confermato automaticamente';
export const isAutoNote = (nota: string) => nota.startsWith(LEGACY_AUTO_NOTE) || /^Ripetuto in \d+ ripetizioni su \d+/.test(nota);

/** Regole in cui il tool riconosce un valore o una forma che va controllato a vista, anche se ripetuto. */
const LOOK: Record<string, string> = {
  'cookie-dati-personali': 'valore riconosciuto come dato personale solo per la forma (non coincide con i dati inseriti durante la navigazione): controllare nelle prove che non sia un identificativo tecnico',
  'elementi-non-classificati': 'elementi senza categoria nelle fonti: la natura (tecnica o di tracciamento) va stabilita a mano',
  'evidenza-asimmetrica': 'confronto della forma dei comandi del banner: guardare lo screenshot',
};

/**
 * Dati personali inviati a terzi: se i valori coincidono con quelli inseriti durante la navigazione il fatto è certo
 * (conta il comportamento del sito, non di chi siano i dati); da guardare solo i valori riconosciuti per nome del
 * parametro o per forma, che possono essere identificativi tecnici.
 */
function lookOf(f: Finding): string | undefined {
  if (f.ruleId === 'dati-personali-a-terzi' && /\|(parametro|forma)\|/.test(f.key ?? ''))
    return 'valori riconosciuti come dati personali solo per il nome del parametro o per la forma (non coincidono con i dati inseriti durante la navigazione): controllare nelle prove che non siano identificativi tecnici';
  // cookie o chiavi con il valore inserito durante la navigazione ("dato di prova"): il fatto è certo
  if (f.ruleId === 'cookie-dati-personali') {
    const found = f.details.filter((d) => /riconosciuto: /.test(d));
    if (found.length && found.every((d) => /riconosciuto: [^;]*\(dato di prova\)/.test(d) && !/riconosciuto: [^;]*,\s*(?![^;,]*\(dato di prova\))[^;,]+;/.test(d))) return undefined;
  }
  return LOOK[f.ruleId];
}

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
    const look = lookOf(p);
    if (look) add(look, at());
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
  return { verifica: 'automatica', motivo: `osservato in tutte le ${of} ripetizioni automatiche, senza cautele sulla prova`, ripetizioni: of };
}
