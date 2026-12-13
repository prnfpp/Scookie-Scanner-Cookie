import { normalizeDeclaredCategory } from '../../classify/classifier.js';
import type { ComparisonRow } from '../../types.js';
import { NON_TECHNICAL } from '../../types.js';
import { CATEGORY_LABEL, executedScenario, groupBy } from '../helpers.js';
import type { RawFinding, Rule } from '../types.js';
import { hostOf, registrableDomain } from '../../util/domains.js';
import { nWords, plural } from '../../util/text.js';

const label = (r: ComparisonRow) =>
  `${r.kind === 'servizio' ? 'servizio' : r.kind === 'storage' ? 'chiave di storage' : 'cookie'} "${r.name}"${r.domain ? ` (${r.domain})` : ''}`;
/** Etichetta con articolo: "Il cookie …", "La chiave di storage …". */
const theLabel = (r: ComparisonRow) => `${r.kind === 'storage' ? 'La' : 'Il'} ${label(r)}`;

const rank = (r: ComparisonRow) => (r.observedCategory === 'tecnico' ? 2 : r.observedCategory === 'sconosciuta' || !r.observedCategory ? 1 : 0);

/** Elementi osservati ma assenti dall'elenco dichiarato. */
export const nonDichiarati: Rule = {
  id: 'elementi-non-dichiarati',
  title: 'Elementi presenti ma non dichiarati',
  defaultSeverity: 'media',
  defaultNorms: ['gdpr13', 'garante2021', 'art122'],
  evaluate({ comparison, declared }) {
    const out: RawFinding[] = [];
    for (const [site, rows] of groupBy(comparison.filter((r) => r.status === 'non-dichiarato'), (r) => r.site)) {
      const src = declared.find((d) => d.site === site)?.source ?? 'elenco dichiarato';
      const nonTech = rows.filter((r) => r.observedCategory && !['tecnico', 'funzionalita', 'sconosciuta'].includes(r.observedCategory));
      // Elenco ricavato in automatico dalla cookie policy: se mancano molti elementi la lettura può essere incompleta.
      const set = declared.find((d) => d.site === site);
      const fromPolicy = /^cookie policy/.test(set?.source ?? '');
      const doubtful = fromPolicy && nonTech.length >= 3;
      out.push({
        site,
        scenario: null,
        pageUrl: null,
        groupKey: 'tutti',
        severity: doubtful ? 'bassa' : undefined,
        headline: nonTech.length && !doubtful ? `${plural(nonTech.length, "1 elemento di tracciamento osservato non compare nell'elenco dichiarato", `${nonTech.length} elementi di tracciamento osservati non compaiono nell'elenco dichiarato`)}` : undefined,
        description:
          (doubtful
            ? `Attenzione: l'elenco dichiarato è stato ricavato in automatico dalle tabelle della cookie policy (${nWords(set!.items.length, 'voce', 'voci')}) e può essere incompleto; verificare a vista la cookie policy prima di considerare questi elementi non dichiarati. `
            : '') +
          `${rows.length === 1 ? '1 elemento osservato non compare' : `${rows.length} elementi osservati non compaiono`} nell'elenco dichiarato (${src})${breakdown(rows)}.`,
        // prima gli elementi di tracciamento, poi i non classificati, in fondo i tecnici
        details: [...rows].sort((x, y) => rank(x) - rank(y)).map((r) => `${label(r)} — categoria osservata: ${CATEGORY_LABEL[r.observedCategory ?? 'sconosciuta']}; scenari: ${r.scenarios.join(', ')}`),
        evidence: [],
      });
    }
    return out;
  },
};

/**
 * Ripartizione degli elementi per categoria osservata, con le tre classi che sommano al totale:
 * tracciamento (statistica, marketing, registrazione delle sessioni, social), tecnici o di funzionalità, non classificati.
 */
function breakdown(rows: ComparisonRow[]): string {
  const isTracking = (r: ComparisonRow) => !!r.observedCategory && NON_TECHNICAL.has(r.observedCategory);
  const isTechnical = (r: ComparisonRow) => r.observedCategory === 'tecnico' || r.observedCategory === 'funzionalita';
  const tracking = rows.filter(isTracking).length;
  const technical = rows.filter(isTechnical).length;
  const other = rows.length - tracking - technical;
  const parts = [
    tracking ? `${tracking} di tracciamento` : '',
    technical ? `${technical} ${technical === 1 ? 'tecnico o di funzionalità' : 'tecnici o di funzionalità'}` : '',
    other ? `${other} ${other === 1 ? 'non classificato' : 'non classificati'}` : '',
  ].filter(Boolean);
  return parts.length ? `: ${parts.join(', ')}` : '';
}

/** Elementi dichiarati ma mai osservati nelle sessioni. */
export const dichiaratiNonOsservati: Rule = {
  id: 'dichiarati-non-osservati',
  title: 'Elementi dichiarati ma non osservati',
  defaultSeverity: 'bassa',
  defaultNorms: ['gdpr13'],
  evaluate({ comparison, declared, sessions }) {
    const out: RawFinding[] = [];
    // voci dichiarate per un altro host (es. un sottodominio fuori perimetro nello stesso elenco del gestore): non potevano
    // comparire su questo sito e non si contano come "non osservate"
    const appliesTo = (r: ComparisonRow) => {
      const d = (r.domain ?? '').replace(/^\./, '').toLowerCase();
      if (!d) return true;
      const h = hostOf(r.site).toLowerCase();
      // i domini di terze parti valgono sempre; dello stesso dominio, solo l'host del sito e i suoi domini superiori
      if (registrableDomain(d) !== registrableDomain(h)) return true;
      return h === d || h.endsWith(`.${d}`);
    };
    for (const [site, rows] of groupBy(comparison.filter((r) => r.status === 'dichiarato-non-osservato' && appliesTo(r)), (r) => r.site)) {
      const src = declared.find((d) => d.site === site)?.source ?? 'elenco dichiarato';
      const accepted = sessions.some((s) => s.site === site && s.scenario === 'accetta' && executedScenario(s));
      // sito senza banner e senza accettazione: l'elenco è di un altro sito (es. la cookie policy del dominio principale)
      // e nessuna sessione poteva attivarne le voci; contarle come "non osservate" non dice nulla di questo sito
      const noBanner = sessions.filter((s) => s.site === site).every((s) => !s.interaction.bannerVisibleBefore && !s.interaction.detectedCmps.length);
      if (!accepted && noBanner) continue;
      const where = accepted ? 'in nessuna sessione, compresa quella con "Accetta"' : 'in nessuna sessione (su questo sito non è stata eseguita un\'accettazione)';
      out.push({
        site,
        scenario: null,
        pageUrl: null,
        groupKey: 'tutti',
        description: `${rows.length === 1 ? "1 elemento dell'elenco dichiarato" : `${rows.length} elementi dell'elenco dichiarato`} (${src}) non ${rows.length === 1 ? 'è stato osservato' : 'sono stati osservati'} ${where}. Possono essere voci obsolete o legate a pagine non campionate.`,
        // L'elenco completo è nell'allegato confronto-dichiarati.csv: qui solo i primi, per leggibilità.
        details: [
          ...rows.slice(0, 15).map((r) => `${label(r)} — categoria dichiarata: ${r.declaredCategories.join(', ')}`),
          ...(rows.length > 15 ? [`… e altri ${rows.length - 15}: elenco completo nell'allegato confronto-dichiarati.csv`] : []),
        ],
        evidence: [],
      });
    }
    return out;
  },
};

/**
 * Categoria dichiarata incoerente (es. analytics tra i "necessari / sempre attivi") o elemento in più categorie.
 * Una scheda per categoria dichiarata, con l'elenco degli elementi: non una scheda per ogni cookie.
 */
export const categoriaIncoerente: Rule = {
  id: 'categoria-incoerente',
  title: 'Categoria dichiarata diversa da quella osservata',
  defaultSeverity: 'media',
  defaultNorms: ['gdpr13', 'garante2021', 'art122'],
  evaluate({ comparison, sessions, declared }) {
    const out: RawFinding[] = [];
    const rows = comparison.filter((r) => r.categoryIssue);
    // motivazione che il sito dà della categoria (descrizione nel centro preferenze), se letta
    const reasonOf = (site: string, cat: string) => quoteWhole(declared.find((d) => d.site === site)?.items.find((it) => it.declaredCategory === cat && it.categoryText)?.categoryText);
    const platforms = (list: ComparisonRow[]) => [...new Set(list.map((r) => sessions.flatMap((s) => s.cookies).find((c) => c.name === r.name && c.classification.platform)?.classification.platform).filter((p): p is string => !!p))];
    for (const [key, list] of groupBy(rows, (r) => `${r.site}|${r.categoryIssue}|${r.categoryIssue === 'incoerente' ? r.declaredCategories.join(' + ') : ''}`)) {
      const r = list[0];
      const names = list.map((x) => `${label(x)} — riconosciuto come ${CATEGORY_LABEL[x.observedCategory ?? 'sconosciuta']}${x.categoryIssue === 'categorie-multiple' ? `; categorie dichiarate: ${x.declaredCategories.join(', ')}` : ''}`);
      const observed = [...new Set(list.map((x) => CATEGORY_LABEL[x.observedCategory ?? 'sconosciuta']))].join(', ');
      if (r.categoryIssue === 'incoerente') {
        const cat = r.declaredCategories.join(', ');
        // sempre attiva e strumenti visti senza consenso (prima della scelta, dopo il rifiuto): la collocazione è la causa
        // di quei rilievi e non può avere priorità più bassa delle sue conseguenze
        const cause = r.declaredAlwaysActive && list.some((x) => x.scenarios.includes('nessuna-azione') || x.scenarios.includes('rifiuta'));
        out.push({
          ...(cause ? { severityVariant: 'causaSenzaConsenso' } : {}),
          site: r.site,
          scenario: null,
          pageUrl: null,
          subjects: platforms(list),
          groupKey: key.split('|').slice(1).join('|'),
          // non c'è una categoria "sbagliata": la categoria dichiarata è tecnica (spesso unica per tecnici e statistica)
          // e sempre attiva, e contiene strumenti riconosciuti come statistica o altro
          ...(r.declaredAlwaysActive ? { title: `Strumenti di ${observed} in una categoria dichiarata sempre attiva` } : {}),
          headline: r.declaredAlwaysActive
            ? `Strumenti di ${observed} nella categoria "${cat}", sempre attiva`
            : `Elementi di ${observed} dichiarati nella categoria tecnica "${cat}"`,
          description:
            `${list.length === 1 ? '1 elemento riconosciuto' : `${list.length} elementi riconosciuti`} come ${observed} ${list.length === 1 ? 'è dichiarato' : 'sono dichiarati'} nella categoria "${cat}", trattata come tecnica${r.declaredAlwaysActive ? ' e "sempre attiva" (non rifiutabile)' : ''}.` +
            (reasonOf(r.site, r.declaredCategories[0] ?? '')
              ? ` Il sito descrive così la categoria nel centro preferenze: «${reasonOf(r.site, r.declaredCategories[0] ?? '')}». La descrizione va confrontata con quanto osservato (identificativi persistenti, destinatari dei dati).`
              : r.declaredAlwaysActive
                ? ' La descrizione con cui il sito motiva la categoria non è stata letta in questa rilevazione: va consultata nel centro preferenze («Gestisci Cookie» o equivalente).'
                : '') +
            (cause ? ' Gli elementi sono attivi anche senza consenso (prima della scelta o dopo il rifiuto): questa collocazione è la causa di quei rilievi e ne ha la stessa priorità.' : ''),
          details: names,
          evidence: [],
        });
      } else {
        out.push({
          site: r.site,
          scenario: null,
          pageUrl: null,
          severity: 'bassa',
          groupKey: 'categorie-multiple',
          description: `${list.length === 1 ? '1 elemento compare' : `${list.length} elementi compaiono`} in più categorie dell'elenco dichiarato.`,
          details: names,
          evidence: [],
        });
      }
    }
    return out;
  },
};

/**
 * Elementi dichiarati come tecnici "sempre attivi" che però compaiono solo dopo l'accettazione
 * (mai prima della scelta né dopo il rifiuto): il sito li tratta di fatto come dipendenti dal consenso.
 */
export const tecnicoDopoConsenso: Rule = {
  id: 'tecnico-solo-dopo-consenso',
  title: 'Elementi dichiarati tecnici che compaiono solo dopo il consenso',
  defaultSeverity: 'media',
  defaultNorms: ['gdpr13', 'garante2021'],
  evaluate({ comparison, sessions }) {
    const out: RawFinding[] = [];
    // Il confronto ha senso solo dove il rifiuto è stato eseguito davvero: altrimenti "solo dopo l'accettazione" non dice nulla
    const rejected = new Set(sessions.filter((s) => s.scenario === 'rifiuta' && s.interaction.outcome === 'eseguito').map((s) => s.site));
    const rows = comparison.filter(
      (r) =>
        rejected.has(r.site) &&
        r.status === 'dichiarato' &&
        // dichiarato anche in una categoria soggetta a consenso (es. tecnici e profilazione): comparire solo dopo
        // il consenso è coerente con quella dichiarazione; l'incoerenza tra le due categorie ha già la sua scheda
        r.declaredCategories.every((c) => normalizeDeclaredCategory(c) === 'tecnico') &&
        r.declaredAlwaysActive &&
        r.scenarios.includes('accetta') &&
        !r.scenarios.includes('rifiuta') &&
        !r.scenarios.includes('nessuna-azione'),
    );
    const platformOf = (r: ComparisonRow) =>
      sessions.flatMap((s) => s.cookies).find((c) => c.name === r.name && c.classification.platform)?.classification.platform ?? 'fornitore non identificato';
    for (const [k, list] of groupBy(rows, (r) => `${r.site}|${platformOf(r)}`)) {
      const [site, platform] = k.split('|');
      const afterRevoke = list.some((r) => r.scenarios.includes('revoca'));
      const host = hostOf(site);
      // Lo stesso elemento su un altro sito dello stesso dominio, già prima della scelta o dopo il rifiuto (es. un cookie
      // sul dominio principale scritto da www e non da app): va detto, o le due schede sembrano contraddirsi.
      const domain = registrableDomain(host);
      const elsewhere = [...new Set(
        comparison
          .filter((o) => o.site !== site && registrableDomain(hostOf(o.site)) === domain && list.some((r) => r.name === o.name && r.kind === o.kind) && (o.scenarios.includes('nessuna-azione') || o.scenarios.includes('rifiuta')))
          .map((o) => `${o.name} su ${hostOf(o.site)}`),
      )];
      out.push({
        site,
        scenario: 'accetta',
        pageUrl: null,
        subjects: [platform],
        groupKey: platform,
        headline: `${platform}: elementi dichiarati tecnici e "sempre attivi" compaiono solo dopo l'accettazione${afterRevoke ? ' e restano dopo la revoca' : ''}`,
        description:
          `Su ${host}, ${list.length === 1 ? '1 elemento dichiarato' : `${list.length} elementi dichiarati`} nella categoria tecnica "sempre attiva" (${platform}) ` +
          `${list.length === 1 ? 'compare' : 'compaiono'} solo nelle sessioni in cui il consenso è stato accettato: non prima della scelta né dopo il rifiuto. ` +
          'Il sito li attiva di fatto in dipendenza del consenso, mentre li dichiara non soggetti a consenso.' +
          (afterRevoke ? ' Sono presenti anche nella sessione con revoca del consenso.' : '') +
          (elsewhere.length
            ? ` Il fatto riguarda solo ${host}: su altri siti dello stesso dominio lo stesso elemento compare già prima della scelta o dopo il rifiuto (${elsewhere.slice(0, 4).join(', ')}), descritto nelle schede su quei momenti. I due siti si comportano in modo diverso.`
            : ''),
        details: list.map((r) => `${label(r)} — categoria dichiarata: ${r.declaredCategories.join(', ')}; scenari in cui compare: ${r.scenarios.join(', ')}`),
        evidence: [],
      });
    }
    return out;
  },
};

/**
 * Citazione del testo del sito: le rilevazioni fino alla 0.1.2 lo leggevano troncato a 1200 caratteri, anche a metà
 * parola; si toglie la parola tagliata e si segnala che il testo è incompleto.
 */
export function quoteWhole(t: string | undefined): string | undefined {
  if (!t) return t;
  const s = t.trim();
  if (/[.!?»")\]]$/.test(s) || s.endsWith('[…]')) return s;
  // si toglie la parola tagliata, non l'ultima frase: può essere proprio quella che motiva la categoria
  return `${s.replace(/\s+\S*$/, '')} […] (testo letto solo in parte: quello completo è nel centro preferenze del sito)`;
}
