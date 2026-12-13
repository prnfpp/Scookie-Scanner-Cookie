import { NON_TECHNICAL } from '../../types.js';
import { hostOf, registrableDomain } from '../../util/domains.js';
import { describeGoogleConsent, originLines, pagesOf, perSession, requestVendor, googleConsentSummary, strongestRequest, requestEvidenceLevel, nReq, CATEGORY_LABEL, groupBy, hostsSummary, isConsentModeDeniedPing, requestExcerpt, sessionEvidence, uetConsentSummary, momentScreenshots, stageWhen, noBannerSites, beforeChoice, scenariosLine } from '../helpers.js';
import type { RawFinding, Rule } from '../types.js';
import type { RequestRecord, Stage } from '../../types.js';
import { COOKIE_STATE_LABEL, isMatomo, matomoCookieMode, UNVERIFIABLE } from '../../classify/firstparty.js';

const isCollect = (r: RequestRecord) => requestEvidenceLevel([r]) === 'raccolta';
const nCol = (n: number) => `${n} ${n === 1 ? 'richiesta' : 'richieste'} di raccolta dati`;
const nRes = (n: number) => `${n} ${n === 1 ? 'download' : 'download'} di script o risorse`;

/**
 * Cosa parte verso il fornitore, con raccolte e script contati a parte e mai sommati:
 * "il browser invia a Matomo (statistica) 12 richieste di raccolta dati e 12 download di script o risorse".
 */
export function sentPhrase(reqs: RequestRecord[], who: string): string {
  const col = reqs.filter(isCollect).length;
  const res = reqs.length - col;
  if (col && res) return `il browser invia a ${who} ${nCol(col)}, oltre a ${nRes(res)}`;
  if (col) return `il browser invia a ${who} ${nCol(col)}`;
  return `il browser esegue ${nRes(res)} da ${who}`;
}

/**
 * Momento delle richieste, separato per tipo: le raccolte e gli script hanno ciascuno il proprio conteggio
 * "al caricamento" / "dopo lo scroll" (rispetto alla pagina in cui partono) e, solo se ce ne sono, "dopo l'apertura delle
 * preferenze".
 */
export function stageBreakdown(reqs: RequestRecord[]): string {
  const at = (rs: RequestRecord[], stage: Stage) => rs.filter((x) => x.stage === stage).length;
  const part = (rs: RequestRecord[]) =>
    `al caricamento: ${at(rs, 'caricamento')}, dopo lo scroll e il movimento del mouse: ${at(rs, 'scroll')}${at(rs, 'preferenze') ? `, dopo l'apertura delle preferenze: ${at(rs, 'preferenze')}` : ''}`;
  const col = reqs.filter(isCollect);
  const res = reqs.filter((r) => !isCollect(r));
  return [col.length ? `${nCol(col.length)} (${part(col)})` : '', res.length ? `${nRes(res.length)} (${part(res)})` : ''].filter(Boolean).join('; ').replace(/^./, (c) => c.toUpperCase());
}

/**
 * Titolo secondo la parte delle richieste: un endpoint sul dominio del sito (es. Matomo ospitato sul sito) non è una
 * terza parte. Senza banner nel sito "prima della scelta" diventa "in assenza di banner".
 */
export function trackerTitle(reqs: RequestRecord[], noBanner: boolean): string {
  const first = reqs.some((r) => r.party === 'prima');
  const third = reqs.some((r) => r.party === 'terza');
  const when = noBanner ? 'in assenza di banner' : 'prima della scelta';
  if (first && third) return `Richieste di tracciamento di prima e terza parte ${when}`;
  if (first) return `Richieste di tracciamento di prima parte ${when}`;
  return `Richieste a terze parti di tracciamento ${when}`;
}

/** Richieste verso tracker (pubblicità, statistica, registrazione sessioni, social) prima della scelta. */
export const richiestaTrackerPrimaDelConsenso: Rule = {
  id: 'richiesta-tracker-prima-del-consenso',
  title: 'Richieste a terze parti di tracciamento prima della scelta',
  defaultSeverity: 'alta',
  defaultNorms: ['art122', 'eprivacy53', 'garante2021', 'edpb2_2023'],
  evaluate({ sessions }) {
    const noBanner = noBannerSites(sessions);
    // Richieste di un fornitore che ha già scritto cookie o storage non tecnici prima della scelta (sul dominio del
    // sito o da terza parte, es. il lettore Spotify incorporato con la telemetria e Sentry): sono lo stesso fatto e
    // sono riportate (accorpate) nel rilievo sui cookie dello stesso fornitore, come dati inviati
    const stored = (s: (typeof sessions)[number]) => [...s.cookies, ...s.storage].filter((c) => c.phase === 'prima' && NON_TECHNICAL.has(c.classification.category) && c.classification.platform);
    const withCookies = new Set(sessions.flatMap((s) => stored(s).map((c) => `${s.site}|${c.classification.platform}`)));
    const items = sessions.flatMap((s) =>
      s.requests
        .filter((r) => r.phase === 'prima' && r.tracker && NON_TECHNICAL.has(r.tracker.category) && !isConsentModeDeniedPing(r))
        .filter((r) => !withCookies.has(`${s.site}|${requestVendor(r)}`))
        .map((r) => ({ s, r })),
    );
    const out: RawFinding[] = [];
    for (const [, group] of groupBy(items, (i) => `${i.s.site}|${requestVendor(i.r)}|${i.r.tracker!.category}`)) {
      const { s, r } = group[0];
      // fornitore della richiesta, o il contenuto incorporato dello stesso fornitore da cui parte
      const vendor = requestVendor(r);
      const reqs = group.map((g) => g.r);
      const pages = [...new Set(reqs.map((x) => x.pageUrl))];
      const nb = noBanner.has(s.site);
      const { when, lead } = stageWhen(reqs.map((x) => x.stage), nb);
      // Come estratto si mostra la richiesta più significativa: una raccolta di dati, se c'è.
      const level = requestEvidenceLevel(reqs);
      const atLoad = reqs.filter((x) => x.stage === 'caricamento');
      // la più forte tra quelle al caricamento, se una raccolta c'è; altrimenti la più forte in assoluto
      const best = strongestRequest(atLoad.length && requestEvidenceLevel(atLoad) === level ? atLoad : reqs);
      const firstAtLoad = best ?? r;
      const consent = describeGoogleConsent(firstAtLoad.consentParams);
      const summary = googleConsentSummary(reqs);
      const uet = uetConsentSummary(reqs);
      const consentShort = summary.short ?? uet.short;
      // Matomo/Piwik ospitato sul sito: stato dei cookie dai fatti osservati (nessuna qualificazione)
      const ownMatomo = isMatomo(vendor) && reqs.every((x) => x.party === 'prima');
      const mode = ownMatomo ? matomoCookieMode(sessions.filter((x) => x.site === s.site)) : null;
      const cookieless = mode?.state === 'senza-cookie';
      // tutte le richieste partono dall'interno di un contenuto di terza parte incorporato (iframe di un altro dominio),
      // per statistica e senza cookie del fornitore: monitoraggio del widget, non delle pagine del sito
      const site = registrableDomain(hostOf(s.site));
      const frameHost = (x: RequestRecord) => (x.frameUrl ? registrableDomain(hostOf(x.frameUrl)) : '');
      const inWidget = r.tracker!.category === 'statistica' && reqs.every((x) => frameHost(x) && frameHost(x) !== site && frameHost(x) !== registrableDomain(x.host));
      const widget = inWidget ? hostOf(reqs[0].frameUrl!) : '';
      out.push({
        site: s.site,
        scenario: s.scenario,
        pageUrl: r.pageUrl,
        title: `${trackerTitle(reqs, nb)}${cookieless ? ': Matomo di prima parte, in modalità senza cookie' : ''}`,
        ...(cookieless ? { severityVariant: 'primaParteSenzaCookie', subjectNote: 'di prima parte, senza cookie' } : inWidget ? { severityVariant: 'nelWidget' } : {}),
        ...(mode && mode.state !== 'con-cookie' ? { unverifiable: UNVERIFIABLE } : {}),
        ...(nb ? { noBanner: true } : {}),
        description:
          `${when[0].toUpperCase()}${when.slice(1)}, ${sentPhrase(reqs, `${vendor} (${CATEGORY_LABEL[r.tracker!.category]})`)}: ${hostsSummary(reqs)}${perSession(reqs, sessions.filter((x) => x.site === s.site))}.` +
          (level === 'risorsa' ? ' Le richieste scaricano risorse del fornitore: non è stato osservato un invio di dati di raccolta.' : '') +
          (inWidget ? ` Tutte le richieste partono dall'interno di un contenuto incorporato di un altro fornitore (${widget}), senza cookie: è il monitoraggio di quel contenuto, che il sito carica ma non configura direttamente.` : '') +
          (cookieless ? ' Matomo è di prima parte (endpoint sul dominio del sito), in modalità senza cookie: nessun cookie scritto e identificativo del visitatore vuoto negli hit; i dati di navigazione sono comunque inviati.' : ''),
        // Solo script o contenuti scaricati: prova più debole di una raccolta di dati
        severity: level === 'risorsa' ? 'media' : undefined,
        evidenceLevel: level,
        subjects: [vendor],
        groupKey: `${vendor}|${r.tracker!.category}`,
        headline:
          level === 'raccolta'
            ? `${cookieless ? 'Matomo di prima parte, in modalità senza cookie,' : `${vendor} (${CATEGORY_LABEL[r.tracker!.category]})`} riceve dati di navigazione ${beforeChoice(nb)}${consentShort ? `, ${consentShort}` : ''}`
            : `Il sito scarica risorse di ${vendor} (${CATEGORY_LABEL[r.tracker!.category]}) ${beforeChoice(nb)}`,
        details: [
          `Richiesta di esempio: ${firstAtLoad.method} ${firstAtLoad.url.slice(0, 200)}`,
          ...(consent ? [`Consenso Google dichiarato nella richiesta di esempio: ${consent}${firstAtLoad.fromServiceWorker ? ' (richiesta inviata da un service worker del sito)' : ''}`] : []),
          ...(summary.detail ? [summary.detail] : []),
          ...(uet.detail ? [uet.detail] : []),
          ...[...new Set(reqs.map((x) => x.purpose).filter(Boolean))].map((x) => `Natura delle richieste: ${x}`),
          stageBreakdown(reqs),
          ...(mode ? [`Stato dei cookie di Matomo: ${COOKIE_STATE_LABEL[mode.state]} — ${mode.facts.join('; ')}`] : []),
          ...(mode ? [mode.userData.length ? `Parametri degli hit che indicano dati dell'utente inviati: ${mode.userData.join(', ')}` : "Negli hit non ci sono parametri con dati dell'utente (uid, _cvar, dimensioni personalizzate con valore)"] : []),
          ...originLines(reqs),
          `Pagine: ${pages.slice(0, 10).join(', ')}`,
          ...(pagesOf(reqs).exitLine ? [pagesOf(reqs).exitLine!] : []),
          scenariosLine([...new Set(group.map((g) => g.s))], nb),
        ],
        evidence: sessionEvidence(s, lead ? momentScreenshots(group.filter((g) => g.s === s).map((g) => g.r.stage)) : ['1-banner']),
        requestExcerpt: requestExcerpt(firstAtLoad, s),
      });
    }
    return out;
  },
};
