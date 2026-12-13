import { consentGrants } from '../rules/helpers.js';
import type { SessionResult } from '../types.js';

/**
 * Sessioni di uno scenario con scelta in cui la scelta non è riuscita, con il banner comparso (scelta per categoria
 * senza categoria statistica separabile, chiusura senza X, comando non trovato). Lo strumento ha cercato comandi,
 * aperto pannelli o chiamato il gestore del consenso: ciò che segue non è più lo stato di chi arriva e non sceglie.
 * Le navigazioni manuali e i percorsi registrati sono scelti dall'operatore: restano come sono.
 */
export const failedAttempt = (s: SessionResult) =>
  s.scenario !== 'nessuna-azione' && !s.manual && !s.replay && s.interaction.outcome !== 'eseguito' && s.interaction.bannerVisibleBefore;

/**
 * "Prima della scelta" si misura solo dove il protocollo è definito: le sessioni senza azione e, nelle altre, fino al
 * clic che esprime la scelta. Le sessioni con una scelta non riuscita non portano prove di quel momento (i loro
 * elementi passano a "dopo", che nessuna regola legge per uno scenario non eseguito); restano per il banner, gli
 * scenari non applicabili e l'inventario. Ritorna anche ciò che vi si è visto di anomalo, per l'appendice dei limiti.
 */
export function setAsideFailedAttempts(sessions: SessionResult[]): { sessions: SessionResult[]; notes: string[] } {
  const notes: string[] = [];
  const out = sessions.map((s) => {
    if (!failedAttempt(s)) return s;
    const updated = s.requests.filter((r) => r.phase === 'prima' && consentGrants(r.consentParams).some((g) => g.how === 'aggiornamento'));
    if (updated.length) notes.push(`${s.id} (${s.scenario}, scelta non riuscita): Google riceve un aggiornamento del consenso a "concesso" senza alcuna scelta (${updated.length === 1 ? '1 richiesta' : `${updated.length} richieste`}); la sessione non conta per "prima della scelta" e il fatto va verificato a mano.`);
    return {
      ...s,
      cookies: s.cookies.map((c) => (c.phase === 'prima' ? { ...c, phase: 'dopo' as const } : c)),
      storage: (s.storage ?? []).map((st) => (st.phase === 'prima' ? { ...st, phase: 'dopo' as const } : st)),
      requests: s.requests.map((r) => (r.phase === 'prima' ? { ...r, phase: 'dopo' as const } : r)),
    };
  });
  return { sessions: out, notes };
}
