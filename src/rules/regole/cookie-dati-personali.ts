import { groupBy, sessionEvidence } from '../helpers.js';
import type { RawFinding, Rule } from '../types.js';
import type { CookieRecord, SessionResult, StorageRecord } from '../../types.js';
import { maskValue, personalNameTerm } from '../../util/pii.js';

export { personalNameTerm };

interface Item {
  s: SessionResult;
  label: string;
  where: string;
  kinds: string[];
  term: string | null;
  preview: string;
  party: string;
  platform?: string;
  sessions: Set<string>;
}

/** Nelle rilevazioni precedenti i tipi non sono registrati: l'unico segno è la maschera "•" nell'anteprima del valore. */
const kindsOf = (x: CookieRecord | StorageRecord): string[] => x.piiKinds ?? (x.valuePreview.includes('•') ? ['dato personale riconosciuto (tipo non registrato)'] : []);

/**
 * Cookie o chiavi di storage con possibili dati personali nel nome o nel valore. I valori sono sempre mascherati
 * (tranne i dati di prova dichiarati): il rilievo dice che cosa è stato riconosciuto, non riporta il dato.
 */
export const cookieDatiPersonali: Rule = {
  id: 'cookie-dati-personali',
  title: 'Cookie con possibili dati personali',
  defaultSeverity: 'media',
  defaultNorms: ['gdpr5', 'art122', 'garante2021'],
  evaluate({ sessions }) {
    const out: RawFinding[] = [];
    for (const [site, list] of groupBy(sessions, (s) => s.site)) {
      const seen = new Map<string, Item>();
      for (const s of list) {
        const add = (key: string, it: Omit<Item, 's' | 'sessions'>) => {
          if (!seen.has(key)) seen.set(key, { s, sessions: new Set(), ...it });
          seen.get(key)!.sessions.add(s.id);
        };
        for (const c of s.cookies) {
          const kinds = kindsOf(c);
          // un cookie riconosciuto (fornitore noto) ha già la sua documentazione: il nome basta a spiegarlo
          const term = c.classification.platform ? null : personalNameTerm(c.name);
          if (kinds.length || term) add(`c|${c.name}|${c.domain}`, { label: `cookie "${c.name}" (${c.domain})`, where: c.phase === 'prima' ? 'prima della scelta' : 'dopo la scelta', kinds, term, preview: c.valuePreview, party: c.party, platform: c.classification.platform });
        }
        for (const st of s.storage) {
          const kinds = kindsOf(st);
          const term = st.classification.platform ? null : personalNameTerm(st.key);
          if (kinds.length || term) add(`s|${st.key}|${st.origin}`, { label: `chiave di storage ${st.kind} "${st.key}" (${st.origin.replace(/^https?:\/\//, '')})`, where: st.phase === 'prima' ? 'prima della scelta' : 'dopo la scelta', kinds, term, preview: st.valuePreview, party: st.party, platform: st.classification.platform });
        }
      }
      const items = [...seen.values()];
      // una scheda per tipo di prova: valore riconosciuto (più forte) e solo nome che richiama un dato (più debole)
      for (const [kind, group] of groupBy(items, (i) => (i.kinds.length ? 'valore' : 'nome'))) {
        const byValue = kind === 'valore';
        const first = group[0];
        out.push({
          site,
          scenario: null,
          pageUrl: null,
          severity: byValue ? 'media' : 'bassa',
          groupKey: kind,
          // la scheda elenca solo le sessioni in cui uno di questi elementi c'era
          sessionIds: [...new Set(group.flatMap((g) => [...g.sessions]))],
          headline: byValue
            ? `${group.length === 1 ? 'Un cookie o una chiave di storage contiene' : `${group.length} cookie o chiavi di storage contengono`} un valore riconosciuto come dato personale`
            : `${group.length === 1 ? 'Un cookie o una chiave di storage ha' : `${group.length} cookie o chiavi di storage hanno`} un nome che richiama un dato personale`,
          description: byValue
            ? `${group.length === 1 ? '1 elemento memorizzato nel browser ha' : `${group.length} elementi memorizzati nel browser hanno`} un valore che per forma è riconosciuto come dato personale (${[...new Set(group.flatMap((g) => g.kinds))].join(', ')}). I valori sono riportati sempre mascherati. Lo strumento non stabilisce se il dato appartenga a una persona reale né a chi sia associato.`
            : `${group.length === 1 ? '1 elemento memorizzato nel browser ha' : `${group.length} elementi memorizzati nel browser hanno`} un nome che richiama un dato personale (${[...new Set(group.map((g) => g.term))].join(', ')}); il valore non è riconosciuto come tale da una forma nota. Il nome è un indizio, non una prova del contenuto.`,
          details: group.map((g) => `${g.label} — ${g.party === 'prima' ? 'prima parte' : 'terza parte'}, ${g.where}${g.term ? `, nome che richiama «${g.term}»` : ''}${g.kinds.length ? `, riconosciuto: ${g.kinds.join(', ')}` : ''}; ${valueText(g.preview)}`),
          evidence: sessionEvidence(first.s, ['3-fine']).filter((e) => !e.file.endsWith('.har')),
        });
      }
    }
    return out;
  },
};

/** Valore del cookie per la scheda: i dati di prova dichiarati restano in chiaro e lo si dice; gli altri sono mascherati. */
function valueText(preview: string | undefined): string {
  if (!preview) return 'valore: (vuoto)';
  if (preview.includes('•')) return `valore (mascherato): ${preview}`;
  const shown = maskValue(preview);
  return shown === preview ? `valore: ${preview} (dato di prova fittizio, vedi «Dati di prova» nel metodo)` : `valore (mascherato): ${shown}`;
}
