import { TEXTS } from '../cmp/heuristic.js';
import type { BannerAnalysis, SessionResult } from '../types.js';

type FirstLayer = BannerAnalysis['firstLayer'];

const unique = (xs: string[]) => [...new Set(xs)];

/**
 * Comandi del primo livello del banner così come risultano oggi: i testi rilevati (`all`) si riclassificano con le
 * regole attuali (le rilevazioni passate possono essere state classificate con regole più strette) e si integrano con
 * ciò che gli scenari eseguiti hanno dimostrato. Se lo scenario "rifiuta" ha cliccato un comando al primo livello,
 * il banner ha un rifiuto al primo livello: la scheda della struttura non può dire il contrario.
 */
export function firstLayerOf(a: BannerAnalysis, sessions: SessionResult[], site: string): FirstLayer {
  const f = a.firstLayer;
  const clickedAt = (scenario: SessionResult['scenario']) =>
    sessions
      // la scelta fatta su un altro sito (navigazione manuale partita altrove) non descrive il banner di questo
      .filter((s) => s.site === site && s.scenario === scenario && !s.interaction.choiceOn && !s.attributedFrom && s.interaction.outcome === 'eseguito' && s.interaction.layer === 'primo-livello')
      .flatMap((s) => (s.interaction.clicked ?? []).map((c) => /"([^"]+)"/.exec(c)?.[1] ?? c));
  const pick = (re: RegExp) => f.all.filter((t) => re.test(t));
  return {
    accept: unique([...f.accept, ...pick(TEXTS.accept), ...clickedAt('accetta')]),
    reject: unique([...f.reject, ...pick(TEXTS.reject), ...clickedAt('rifiuta')]),
    // solo il testo: un link all'informativa ("Maggiori informazioni") non è un comando per le preferenze
    preferences: unique([...f.preferences, ...f.all.filter((t) => TEXTS.preferences.test(t))]),
    close: f.close,
    all: f.all,
  };
}
