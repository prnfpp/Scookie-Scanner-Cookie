import { choiceHow, describeGoogleConsent, consentGrants, nReq, groupBy, hostsSummary, isConsentModeDeniedPing, requestExcerpt, sessionEvidence, stageWhen, noBannerSites, scenariosLine } from '../helpers.js';
import type { RawFinding, Rule } from '../types.js';

/**
 * Ping Google in Consent Mode con consenso negato o non impostato (gcs=G100, G1--…), prima della scelta
 * o dopo il rifiuto. Separati dalle altre richieste perché la loro valutazione giuridica è discussa:
 * il report si limita a documentarli.
 */
export const consentModeSenzaConsenso: Rule = {
  id: 'consent-mode-senza-consenso',
  title: 'Ping Google Consent Mode senza consenso',
  defaultSeverity: 'media',
  defaultNorms: ['art122', 'eprivacy53', 'edpb2_2023'],
  evaluate({ sessions }) {
    const noBanner = noBannerSites(sessions);
    const items = sessions.flatMap((s) =>
      s.requests
        .filter((r) => isConsentModeDeniedPing(r) && (r.phase === 'prima' || s.scenario === 'rifiuta'))
        .map((r) => ({ s, r })),
    );
    const out: RawFinding[] = [];
    for (const [, group] of groupBy(items, (i) => `${i.s.site}|${i.r.phase}`)) {
      const { s, r } = group[0];
      const reqs = group.map((g) => g.r);
      const gcs = [...new Set(reqs.map((x) => x.consentParams!.gcs))];
      const nb = noBanner.has(s.site);
      const when = r.phase === 'prima' ? stageWhen(reqs.map((x) => x.stage), nb).when : `dopo il rifiuto (eseguito ${choiceHow(s.interaction)})`;
      out.push({
        site: s.site,
        scenario: s.scenario,
        pageUrl: r.pageUrl,
        description:
          `${when[0].toUpperCase()}${when.slice(1)}, il browser invia ${nReq(reqs.length)} con parametro Google Consent Mode ` +
          `gcs=${gcs.join('/')} (consenso negato o non impostato) a ${hostsSummary(reqs)}. ` +
          `Le richieste partono comunque e trasmettono dati della navigazione.`,
        evidenceLevel: 'raccolta',
        groupKey: r.phase,
        headline: `Google riceve segnali di Consent Mode con consenso negato o non impostato ${r.phase === 'prima' ? (nb ? 'in assenza di banner' : 'prima della scelta') : 'dopo il rifiuto'}`,
        ...(nb ? { noBanner: true } : {}),
        details: [`Esempio: ${r.url.slice(0, 250)}`, ...[...new Set(reqs.map((x) => describeGoogleConsent(x.consentParams)).filter(Boolean))].map((d) => `Significato: ${d}`), scenariosLine([...new Set(group.map((g) => g.s))], nb)],
        evidence: sessionEvidence(s, r.phase === 'prima' ? ['1-banner'] : ['2-dopo-scelta', '3-fine']),
        requestExcerpt: requestExcerpt(r, s),
      });
    }
    return out;
  },
};

/**
 * Segnali di Consent Mode dichiarati "concessi" nelle richieste che partono prima di qualsiasi scelta sul banner (cioè
 * prima del clic che la esprime; aprire le preferenze non è una scelta). Due fatti distinti:
 * concesso nell'impostazione predefinita (gcd: t, u, v) e concesso da un aggiornamento senza alcuna scelta (r, n).
 * I ping con tutti i segnali negati hanno la loro regola.
 */
export const consentModePredefinitoConcesso: Rule = {
  id: 'consent-mode-predefinito-concesso',
  title: 'Consent Mode: segnali concessi prima della scelta',
  defaultSeverity: 'media',
  defaultNorms: ['art122', 'eprivacy53', 'edpb2_2023'],
  evaluate({ sessions }) {
    const noBanner = noBannerSites(sessions);
    const items = sessions.flatMap((s) =>
      s.requests
        .filter((r) => r.phase === 'prima' && r.consentParams)
        .map((r) => ({ s, r, grants: consentGrants(r.consentParams) }))
        .filter((i) => i.grants.length > 0),
    );
    const out: RawFinding[] = [];
    const label = (g: { signal: string; how: string }) => `${g.signal} (${g.how === 'predefinito' ? 'concesso per impostazione predefinita' : g.how === 'aggiornamento' ? 'concesso da un aggiornamento' : 'stato corrente, origine non distinguibile'})`;
    // una scheda per combinazione di segnali e origine: "solo analytics predefinito", "segnali pubblicitari" e "aggiornamento senza scelta" sono fatti diversi
    for (const [, group0] of groupBy(items, (i) => `${i.s.site}|${i.grants.map((g) => `${g.signal}:${g.how}`).sort().join('+')}`)) {
      // l'esempio viene da una sessione senza azione, se c'è: il fatto è "prima della scelta", non dello scenario
      const group = [...group0].sort((a, b) => Number(b.s.scenario === 'nessuna-azione') - Number(a.s.scenario === 'nessuna-azione'));
      const { s, r } = group[0];
      const reqs = group.map((g) => g.r);
      const grants = [...group[0].grants].sort((a, b) => a.signal.localeCompare(b.signal));
      const updated = grants.some((g) => g.how === 'aggiornamento');
      const ads = grants.some((g) => g.signal !== 'analytics_storage');
      const nb = noBanner.has(s.site);
      const when = stageWhen(reqs.map((x) => x.stage), nb).when;
      const sessionsIn = [...new Set(group.map((g) => g.s))];
      out.push({
        site: s.site,
        scenario: s.scenario,
        pageUrl: r.pageUrl,
        description:
          `${when[0].toUpperCase()}${when.slice(1)}, il browser invia ${nReq(reqs.length)} a ${hostsSummary(reqs)} con parametri di Google Consent Mode che dichiarano: ${grants.map(label).join('; ')}. ` +
          (updated
            ? 'Un aggiornamento a "concesso" compare prima di qualsiasi scelta sul banner: lo strumento non ne conosce l\'origine (logica del sito, stato già memorizzato o altro).'
            : grants.every((g) => g.how === 'predefinito')
              ? 'Il valore predefinito di Consent Mode, letto dal parametro gcd, è "concesso" già al caricamento.'
              : 'Il solo parametro gcs dà lo stato corrente e non permette di distinguere il valore predefinito da un aggiornamento.'),
        evidenceLevel: 'raccolta',
        groupKey: `concesso-prima|${grants.map((g) => `${g.signal}:${g.how}`).join('+')}`,
        headline: updated
          ? 'Google riceve un aggiornamento del consenso a "concesso" prima di qualsiasi scelta'
          : `Google riceve ${ads ? 'segnali di consenso pubblicitari concessi per impostazione predefinita' : 'il segnale analytics_storage concesso per impostazione predefinita'} ${nb ? 'in assenza di banner' : 'prima della scelta'}`,
        ...(nb ? { noBanner: true } : {}),
        details: [
          `Esempio: ${r.url.slice(0, 250)}`,
          ...[...new Set(reqs.map((x) => describeGoogleConsent(x.consentParams)).filter(Boolean))].slice(0, 4).map((d) => `Significato: ${d}`),
          `Sessioni in cui compare: ${sessionsIn.map((x) => `${x.id} (${x.scenario}; banner ${x.interaction.bannerVisibleBefore ? 'visibile' : 'non visibile'})`).slice(0, 6).join(', ')}${sessionsIn.length > 6 ? ` e altre ${sessionsIn.length - 6}` : ''}`,
          scenariosLine(sessionsIn, nb),
        ],
        evidence: sessionEvidence(s, ['1-banner']),
        requestExcerpt: requestExcerpt(r, s),
      });
    }
    return out;
  },
};
