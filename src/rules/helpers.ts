import { NON_TECHNICAL, STAGE_LABEL, type Category, type CookieRecord, type RequestRecord as Req, type InteractionReport, type Evidence, type RequestRecord, type ScenarioName, type SessionResult, type Stage, type StorageRecord } from '../types.js';

export const CATEGORY_LABEL: Record<Category, string> = {
  tecnico: 'tecnico',
  funzionalita: 'funzionalità',
  statistica: 'statistica',
  marketing: 'marketing/pubblicità',
  'registrazione-sessioni': 'registrazione sessioni/heatmap',
  social: 'social',
  sconosciuta: 'non classificata',
};

export function groupBy<T>(items: T[], key: (t: T) => string): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const i of items) {
    const k = key(i);
    const list = m.get(k) ?? [];
    list.push(i);
    m.set(k, list);
  }
  return m;
}

export function sessionEvidence(s: SessionResult, labels: string[]): Evidence[] {
  const out = s.screenshots.filter((e) => labels.some((l) => e.label.includes(l)));
  if (s.har) out.push({ label: `HAR sessione ${s.id}${s.attributedFrom && s.attributedFrom.session !== s.id ? ` (file della sessione ${s.attributedFrom.session}, avviata da ${s.attributedFrom.site.replace(/^https?:\/\//, '')} e attribuita a questo sito)` : ''}`, file: s.har });
  return out;
}

/** Estratto di una richiesta per la scheda della criticità (il dettaglio completo è nel HAR). */
export function requestExcerpt(r: RequestRecord, s: SessionResult): Record<string, unknown> {
  return {
    sessione: s.id,
    har: s.har,
    seq: r.seq,
    momento: r.at,
    // solo per le richieste partite dopo una scelta: un valore negativo (richiesta precedente al clic) confonde chi legge
    ...(r.msFromChoice != null && r.msFromChoice >= 0 && s.scenario !== 'nessuna-azione' ? { msDallaScelta: r.msFromChoice } : {}),
    ...(r.msFromRevoke != null ? { msDallaRevoca: r.msFromRevoke } : {}),
    metodo: r.method,
    url: r.url.length > 500 ? `${r.url.slice(0, 500)}…` : r.url,
    tipo: r.resourceType,
    stato: r.status,
    pagina: r.pageUrl,
    ...(r.sentOnExit ? { inviataAllUscita: true } : {}),
    ...(r.fromServiceWorker ? { daServiceWorker: true } : {}),
    ...(r.purpose ? { natura: r.purpose } : {}),
    ...(r.consentParams ? { parametriConsenso: r.consentParams } : {}),
    ...(describeGoogleConsent(r.consentParams) ? { consensoGoogle: describeGoogleConsent(r.consentParams) } : {}),
  };
}

/**
 * Ping di Google Consent Mode con consenso negato o non impostato per ad_storage e analytics_storage.
 * Formato gcs: G1<ad_storage><analytics_storage>, dove 1 = concesso, 0 = negato, "-" = non impostato.
 */
export function isConsentModeDeniedPing(r: RequestRecord): boolean {
  const gcs = r.consentParams?.gcs;
  return !!gcs && /^G1[0-][0-]$/.test(gcs);
}

export const fmtDate = (iso: string | null) => (iso ? iso.slice(0, 10) : 'sessione');

export function hostsSummary(reqs: RequestRecord[], max = 5): string {
  const hosts = [...new Set(reqs.map((r) => r.host))];
  return hosts.slice(0, max).join(', ') + (hosts.length > max ? ` e altri ${hosts.length - max}` : '');
}

/**
 * Siti senza alcun meccanismo di consenso: in nessuna sessione valida è comparso un banner né è stato riconosciuto un
 * gestore del consenso. Lo stesso criterio della regola "banner-assente".
 */
export function noBannerSites(sessions: SessionResult[]): Set<string> {
  const out = new Set<string>();
  for (const [site, list] of groupBy(sessions, (s) => s.site)) {
    if (!list.some((s) => s.interaction.bannerVisibleBefore || s.interaction.detectedCmps.length)) out.add(site);
  }
  return out;
}

/** Momento rispetto al consenso: "prima di qualsiasi scelta sul banner" oppure, se il banner non c'è, "senza alcun meccanismo". */
export const NO_BANNER = 'senza alcun meccanismo di consenso (nessun banner rilevato)';
export const beforeChoice = (noBanner: boolean) => (noBanner ? NO_BANNER : 'prima di qualsiasi scelta sul banner');

/**
 * Descrive quando compaiono gli elementi di una criticità "prima della scelta":
 * già al caricamento oppure solo dopo un'interazione che non è una scelta sul banner (lo scroll, o l'apertura delle
 * preferenze). Senza banner nel sito la scelta non esiste: si dice che manca qualsiasi meccanismo di consenso.
 * `lead` è il momento in breve, per i titoli (vuoto se già al caricamento).
 */
export function stageWhen(stages: Stage[], noBanner = false): { when: string; lead: string } {
  const only = (...allowed: Stage[]) => stages.length > 0 && stages.every((s) => allowed.includes(s));
  const before = beforeChoice(noBanner);
  if (only('scroll')) return { lead: 'dopo lo scroll, ', when: `${before}, ma solo dopo lo scroll della pagina e il movimento del mouse` };
  if (only('preferenze')) return { lead: "dopo l'apertura delle preferenze, ", when: `${before}, ma solo dopo l'apertura delle preferenze del banner` };
  if (only('scroll', 'preferenze')) {
    return {
      lead: "dopo lo scroll o l'apertura delle preferenze, ",
      when: `${before}, ma solo dopo un'interazione: in alcuni casi lo scroll della pagina e il movimento del mouse, in altri l'apertura delle preferenze del banner`,
    };
  }
  return { lead: '', when: `${before}, già al caricamento della pagina` };
}

/**
 * Screenshot per un elemento comparso prima della scelta, dagli stadi osservati nella sessione mostrata: quello a fine
 * pagina serve solo se lì l'elemento compare dopo lo scroll. Dopo l'apertura delle preferenze la fine della sessione è
 * già successiva alla scelta e non mostrerebbe quel momento.
 */
export const momentScreenshots = (stages: Stage[]) => (stages.includes('scroll') && !stages.includes('caricamento') ? ['1-banner', '3-fine'] : ['1-banner']);

/**
 * Riga "Scenari" di un rilievo: solo gli scenari eseguiti davvero. Uno scenario con scelta in cui la scelta non c'è
 * stata (nessun banner, comando non trovato) ha osservato soltanto lo stato senza scelta: si elenca a parte, come non
 * eseguito, con il motivo.
 */
export function scenariosLine(sessions: SessionResult[], noBanner: boolean): string {
  const done = [...new Set(sessions.filter(executedScenario).map((s) => s.scenario))];
  // con il banner presente, una sessione in cui la scelta non c'è stata osserva l'arrivo senza scelta: non si elenca
  // come scenario a parte (sembrerebbe eseguito); si dice solo quando è l'unica cosa osservata o manca il banner
  const skipped = noBanner || !done.length ? [...new Set(sessions.filter((s) => !executedScenario(s)).map((s) => s.scenario))].filter((x) => !done.includes(x)) : [];
  const why = noBanner ? 'nessun banner' : 'scelta non eseguita';
  return `Scenari: ${done.join(', ') || 'nessuno'}${skipped.length ? `; ${skipped.length === 1 ? `${skipped[0]} non eseguito` : `non eseguiti: ${skipped.join(', ')}`} (${why})` : ''}`;
}

/** Scenario eseguito: "nessuna azione", oppure uno scenario con scelta in cui la scelta è avvenuta. */
export const executedScenario = (s: SessionResult) => s.scenario === 'nessuna-azione' || s.interaction.outcome === 'eseguito';
/** Scenario da riportare per una sessione: se la scelta non è stata eseguita, ha osservato solo l'arrivo senza scelta. */
export const observedScenario = (s: SessionResult): ScenarioName => (executedScenario(s) ? s.scenario : 'nessuna-azione');

export const stageLabel = (s: Stage, noBanner = false) => (noBanner && s === 'scroll' ? 'dopo lo scroll della pagina e il movimento del mouse, in assenza di banner' : STAGE_LABEL[s]);

/**
 * Media per sessione di un gruppo di richieste: un totale su molte sessioni (es. 560 in 45 sessioni) va letto insieme
 * al numero di sessioni. Vuoto con una sola sessione.
 */
export function perSession(reqs: RequestRecord[], sessions: SessionResult[]): string {
  const n = sessions.filter((s) => s.requests.some((r) => reqs.includes(r))).length;
  if (n < 2) return '';
  const avg = Math.round(reqs.length / n);
  return ` (in ${n} sessioni, in media ${avg === 0 ? 'meno di 1' : avg} per sessione)`;
}

/** "1 richiesta", "3 richieste". */
export const nReq = (n: number) => `${n} ${n === 1 ? 'richiesta' : 'richieste'}`;

/**
 * Come è stata eseguita la scelta, descrivendo l'elemento realmente cliccato:
 * "cliccando il pulsante "Rifiuta tutti"", "chiudendo il banner con la X di chiusura (…)", "tramite l'API del CMP".
 */
export function choiceHow(i: InteractionReport): string {
  if (i.via === 'api') return `tramite l'API del gestore del consenso, senza click su un pulsante (${i.detail})`;
  const els = (i.clicked?.length ? i.clicked : [i.detail]).map(withArticle);
  if (i.layer === 'chiusura-x') return `chiudendo il banner con ${els[0]}`;
  return `cliccando ${els.join(' e poi ')}`;
}

/** "pulsante "Rifiuta"" → "il pulsante "Rifiuta""; "X di chiusura" → "la X di chiusura". */
export const withArticle = (label: string) =>
  /^(pulsante|link)\b/.test(label) ? `il ${label}` : /^X\b/.test(label) ? `la ${label}` : label;

/** Livelli di forza della prova, dal più debole al più forte. */
export type EvidenceLevel = 'risorsa' | 'raccolta' | 'identificativo';

export const EVIDENCE_LABEL: Record<EvidenceLevel, string> = {
  risorsa: 'risorsa scaricata dal fornitore (script, contenuto o immagine statica): nessun dato di raccolta osservato',
  raccolta: 'dati di navigazione inviati al fornitore (richiesta di raccolta con parametri)',
  identificativo: 'identificativo memorizzato nel browser (cookie o storage)',
};

/**
 * Telemetria dello script di un fornitore, verso un host dedicato al funzionamento dello script e non alla raccolta
 * (es. metrics.hotjar.io: errori e prestazioni dello script di Hotjar; i dati delle sessioni vanno a content.hotjar.io).
 * Elenco chiuso: un host "metrics." di un altro fornitore può essere una raccolta vera (es. Adobe Analytics su dominio proprio).
 */
const SCRIPT_TELEMETRY = [/^metrics\.hotjar\.io$/];
export const isScriptTelemetry = (r: RequestRecord) => SCRIPT_TELEMETRY.some((re) => re.test(r.host));

/**
 * Forza della prova di un gruppo di richieste: scaricare uno script è meno di inviare una raccolta di dati.
 * Raccolta = richiesta POST, oppure richiesta di tipo pixel/beacon/xhr/fetch con parametri nell'URL.
 */
export function requestEvidenceLevel(reqs: RequestRecord[]): EvidenceLevel {
  const isCollect = (r: RequestRecord) => {
    // telemetria dello script del fornitore (funzionamento dello script, non navigazione dell'utente): come una risorsa
    if (isScriptTelemetry(r)) return false;
    if (r.method !== 'GET' && r.method !== 'HEAD') return true;
    const hasQuery = r.url.includes('?') && r.url.split('?')[1].length > 0;
    return ['image', 'ping', 'xhr', 'fetch', 'beacon', 'eventsource', 'websocket', 'other'].includes(r.resourceType) && hasQuery;
  };
  return reqs.some(isCollect) ? 'raccolta' : 'risorsa';
}

/**
 * La richiesta che meglio sostiene il livello di prova: una raccolta di dati (meglio se POST e con parametri di consenso)
 * prima di uno script; la telemetria dello script stesso (host metrics.*) per ultima.
 */
export function strongestRequest(reqs: RequestRecord[]): RequestRecord {
  // Dopo una scelta: le richieste nel primo secondo e mezzo sono spesso la registrazione della scelta stessa (es. la
  // chiamata che salva il rifiuto) e non provano una raccolta successiva; meglio una richiesta su una pagina seguente.
  const firstPage = reqs.find((r) => r.msFromChoice != null)?.pageUrl;
  const score = (r: RequestRecord) =>
    (requestEvidenceLevel([r]) === 'raccolta' ? 10 : 0) +
    (r.method === 'POST' ? 3 : 0) +
    (r.consentParams ? 1 : 0) -
    (/^metrics\./.test(r.host) ? 6 : 0) -
    (r.fromServiceWorker ? 2 : 0) -
    (r.msFromChoice != null && r.msFromChoice >= 0 && r.msFromChoice < 1500 ? 8 : 0) +
    (r.msFromChoice != null && firstPage && r.pageUrl !== firstPage ? 2 : 0) -
    (uetConsent(r)?.consentOnly ? 4 : 0);
  return reqs.reduce((best, r) => (score(r) > score(best) ? r : best), reqs[0]);
}

/**
 * Consent Mode di Microsoft Advertising (UET): asc=G concesso, asc=D negato; evt=consent è il solo segnale di
 * consenso, senza evento di navigazione.
 */
export function uetConsent(r: RequestRecord): { state: 'concesso' | 'negato' | null; consentOnly: boolean } | null {
  if (!/(^|\.)bat\.bing\.(com|net)$/.test(r.host)) return null;
  let q: URLSearchParams;
  try {
    q = new URL(r.url).searchParams;
  } catch {
    return null;
  }
  const asc = q.get('asc');
  const state = asc === 'G' ? 'concesso' : asc === 'D' ? 'negato' : null;
  if (!state && !q.get('evt')) return null;
  return { state, consentOnly: q.get('evt') === 'consent' };
}

/** Segnali di consenso Microsoft UET in un gruppo di richieste, per il dettaglio delle schede. */
export function uetConsentSummary(reqs: RequestRecord[]): { short: string | null; detail: string | null } {
  const xs = reqs.map(uetConsent).filter((x): x is NonNullable<ReturnType<typeof uetConsent>> => !!x);
  if (!xs.length) return { short: null, detail: null };
  const denied = xs.filter((x) => x.state === 'negato').length;
  const granted = xs.filter((x) => x.state === 'concesso').length;
  const unset = xs.length - denied - granted;
  const only = xs.filter((x) => x.consentOnly).length;
  const parts = [denied ? `asc=D, consenso negato (${nReq(denied)})` : '', granted ? `asc=G, consenso concesso (${nReq(granted)})` : '', unset ? `senza parametro asc (${nReq(unset)})` : ''].filter(Boolean);
  const detail = `Consent Mode di Microsoft UET nelle richieste: ${parts.join('; ')}${only ? `; ${only} sono il solo segnale di consenso (evt=consent), senza evento di navigazione` : ''}.`;
  const short = denied === xs.length ? 'con consenso negato dichiarato (asc=D)' : granted === xs.length ? 'con consenso dichiarato come concesso (asc=G)' : null;
  return { short, detail };
}

/**
 * Stato del consenso Google in poche parole, per i titoli della sintesi:
 * "con ad_storage negato (senza cookie pubblicitari)" oppure "senza alcun segnale di consenso (Consent Mode assente)".
 */
/**
 * Segnali di consenso Google in un gruppo di richieste: la frase per il titolo vale solo se tutte le richieste
 * con parametri di consenso dicono la stessa cosa; altrimenti lo si dichiara. Più il dettaglio con i conteggi.
 */
export function googleConsentSummary(reqs: RequestRecord[]): { short: string | null; detail: string | null } {
  const withParams = reqs.filter((r) => r.consentParams?.gcs || r.consentParams?.gcd);
  if (!withParams.length) return { short: null, detail: null };
  const counts = new Map<string, { n: number; sw: number }>();
  for (const r of withParams) {
    const k = googleConsentShort(r.consentParams) ?? `gcs=${r.consentParams!.gcs ?? '—'}, gcd=${r.consentParams!.gcd ?? '—'}`;
    const c = counts.get(k) ?? { n: 0, sw: 0 };
    c.n++;
    if (r.fromServiceWorker) c.sw++;
    counts.set(k, c);
  }
  const detail = `Segnali di consenso Google nelle richieste: ${[...counts]
    .map(([k, c]) => `${k} (${c.n === 1 ? '1 richiesta' : `${c.n} richieste`}${c.sw ? `, di cui ${c.sw} da service worker` : ''})`)
    .join('; ')}`;
  const shorts = [...new Set(withParams.map((r) => googleConsentShort(r.consentParams)))];
  const short = shorts.length === 1 && shorts[0] ? shorts[0] : counts.size > 1 ? 'con segnali di consenso diversi tra le richieste' : null;
  return { short, detail };
}

export function googleConsentShort(params: Record<string, string> | undefined): string | null {
  if (!params) return null;
  const gcs = params.gcs;
  if (gcs && /^G1[01-][01-]$/.test(gcs)) {
    if (gcs[2] === '0') return 'con ad_storage negato, cioè senza cookie pubblicitari';
    if (gcs[2] === '1') return 'con consenso pubblicitario dichiarato come concesso';
  }
  const letters = (params.gcd ?? '').slice(2).match(/[a-z]/g) ?? [];
  if (letters.length >= 4 && letters.slice(0, 4).every((l) => l === 'l')) return 'senza alcun segnale di consenso (Consent Mode non impostato)';
  return null;
}

/**
 * Le quattro lettere di gcd (ad_storage, analytics_storage, ad_user_data, ad_personalization). Dopo ogni lettera c'è un
 * codice di una cifra o di una lettera maiuscola (es. 13q3vPq2q5l1: la P segue la lettera di analytics_storage); le
 * lettere dei segnali sono sempre minuscole. `upperCode`: la forma con il codice maiuscolo, per posizione (le prime due
 * lettere coincidono con gcs nei dati raccolti, le altre due non hanno un riscontro indipendente).
 */
export function parseGcd(gcd: string | undefined): { letters: string[]; upperCode: boolean } | null {
  const g = gcd ?? '';
  const m = /^1\d?([a-z])[0-9A-Z]([a-z])[0-9A-Z]([a-z])[0-9A-Z]([a-z])/.exec(g) ?? /^1\d?([a-z])\d([a-z])\d([a-z])\d([a-z])/i.exec(g);
  if (!m) return null;
  return { letters: [m[1], m[2], m[3], m[4]].map((l) => l.toLowerCase()), upperCode: /^1\d?[a-z][0-9A-Z][a-z][0-9A-Z]/.test(g) && /[A-Z]/.test(g.slice(2)) };
}

const GCS: Record<string, string> = { '1': 'concesso', '0': 'negato', '-': 'non impostato' };
const GCD: Record<string, string> = {
  l: 'non impostato',
  p: 'negato (predefinito)',
  q: 'negato (predefinito e dopo l\'aggiornamento)',
  t: 'concesso (predefinito)',
  r: 'concesso dopo l\'aggiornamento (predefinito negato)',
  m: 'negato (dopo l\'aggiornamento)',
  n: 'concesso (dopo l\'aggiornamento)',
  u: 'negato dopo l\'aggiornamento (predefinito concesso)',
  v: 'concesso (predefinito e dopo l\'aggiornamento)',
};

export type ConsentState = 'concesso' | 'negato' | 'non impostato';
const GCD_STATE: Record<string, ConsentState> = { l: 'non impostato', p: 'negato', q: 'negato', m: 'negato', u: 'negato', t: 'concesso', r: 'concesso', n: 'concesso', v: 'concesso' };
const SIGNALS = ['ad_storage', 'analytics_storage', 'ad_user_data', 'ad_personalization'] as const;

/**
 * Stato dei quattro segnali di Consent Mode al momento della richiesta, letto da gcd (tutti e quattro) o da gcs
 * (solo ad_storage e analytics_storage). Il valore è lo stato in vigore nella richiesta, non solo il predefinito.
 */
export function googleConsentStates(params: Record<string, string> | undefined): Partial<Record<(typeof SIGNALS)[number], ConsentState>> {
  const out: Partial<Record<(typeof SIGNALS)[number], ConsentState>> = {};
  if (!params) return out;
  const gcs = /^G1([01-])([01-])$/.exec(params.gcs ?? '');
  if (gcs) {
    out.ad_storage = GCS_STATE[gcs[1]];
    out.analytics_storage = GCS_STATE[gcs[2]];
  }
  const gcd = parseGcd(params.gcd);
  if (gcd) SIGNALS.forEach((n, i) => {
    const st = GCD_STATE[gcd.letters[i]];
    if (st) out[n] = st;
  });
  return out;
}
/**
 * Segnali di Consent Mode dichiarati "concessi" in una richiesta, distinguendo come: `predefinito` (lettere t, u, v di
 * gcd: concesso già nell'impostazione predefinita), `aggiornamento` (r, n: concesso da un comando di aggiornamento, con
 * predefinito negato o assente) e `non distinguibile` (solo gcs, che dà lo stato corrente e non la sua origine).
 */
type Grant = { signal: (typeof SIGNALS)[number]; how: 'predefinito' | 'aggiornamento' | 'non distinguibile' };
export function consentGrants(params: Record<string, string> | undefined): Grant[] {
  if (!params) return [];
  const gcd = parseGcd(params.gcd);
  if (gcd) {
    return SIGNALS.flatMap((signal, i): Grant[] => {
      const l = gcd.letters[i];
      return 'tuv'.includes(l) ? [{ signal, how: 'predefinito' }] : 'rn'.includes(l) ? [{ signal, how: 'aggiornamento' }] : [];
    });
  }
  return Object.entries(googleConsentStates(params))
    .filter(([, v]) => v === 'concesso')
    .map(([signal]): Grant => ({ signal: signal as (typeof SIGNALS)[number], how: 'non distinguibile' }));
}

const GCS_STATE: Record<string, ConsentState> = { '1': 'concesso', '0': 'negato', '-': 'non impostato' };

/**
 * Traduce i parametri di Google Consent Mode in linguaggio leggibile.
 * gcs = G1<ad_storage><analytics_storage>; gcd codifica ad_storage, analytics_storage, ad_user_data, ad_personalization.
 */
export function describeGoogleConsent(params: Record<string, string> | undefined): string | null {
  if (!params) return null;
  const parts: string[] = [];
  const gcs = /^G1([01-])([01-])$/.exec(params.gcs ?? '');
  if (gcs) parts.push(`gcs=${params.gcs}: ad_storage ${GCS[gcs[1]]}, analytics_storage ${GCS[gcs[2]]}`);
  // le lettere possono arrivare in maiuscolo (es. 13v3vPv2v5l1): il significato si legge sulla minuscola
  const gcd = parseGcd(params.gcd);
  if (gcd) {
    const names = ['ad_storage', 'analytics_storage', 'ad_user_data', 'ad_personalization'];
    parts.push(`gcd=${params.gcd}: ${names.map((n, i) => `${n} ${GCD[gcd.letters[i]] ?? `codice "${gcd.letters[i]}"`}`).join(', ')}${gcd.upperCode ? ' (codice con lettera maiuscola: lettura per posizione, da riscontrare nel file HAR)' : ''}`);
  } else if (params.gcd) parts.push(`gcd=${params.gcd}: codice in un formato non documentato, da leggere nel file HAR`);
  if (params.npa === '1') parts.push('npa=1: annunci non personalizzati richiesti');
  return parts.length ? parts.join('; ') : null;
}

/**
 * Fornitori non tecnici attivi dopo il rifiuto, per sito: cookie scritti dopo la scelta e richieste a tracker
 * (esclusi i ping di Consent Mode con consenso negato). Serve ad accorpare i fatti degli altri scenari (revoca,
 * personalizza) che ripetono lo stesso comportamento del rifiuto.
 */
export function activeAfterReject(sessions: SessionResult[]): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const s of sessions.filter((x) => x.scenario === 'rifiuta' && x.interaction.outcome === 'eseguito')) {
    const set = out.get(s.site) ?? new Set<string>();
    for (const c of s.cookies) if (cookieActivity(c, 'scelta')) set.add(cookieVendor(c));
    for (const st of s.storage ?? []) if (storageActivity(st, 'scelta')) set.add(storageVendor(st));
    for (const r of s.requests) if (r.phase === 'dopo' && r.tracker && NON_TECHNICAL.has(r.tracker.category) && !isConsentModeDeniedPing(r)) set.add(requestVendor(r));
    out.set(s.site, set);
  }
  return out;
}

/**
 * Rimando ai rilievi di un'altra regola sullo stesso fornitore, risolto dopo la numerazione (es. "vedi R-004").
 * Se non c'è un rilievo corrispondente diventa il titolo della regola.
 */
export const refTo = (ruleId: string, subject: string, category?: string) => `{{rilievi:${ruleId}:${subject}${category ? `:${category}` : ''}}}`;

/**
 * Cookie non tecnico attivo dopo la scelta (stage "scelta") o dopo la revoca (stage "revoca"): scritto per la prima
 * volta in quel momento ("nuovo") o già presente e riscritto, cioè con valore o scadenza cambiati ("rinnovato").
 */
export function cookieActivity(c: CookieRecord, stage: 'scelta' | 'revoca'): 'nuovo' | 'rinnovato' | null {
  if (!NON_TECHNICAL.has(c.classification.category)) return null;
  if (stage === 'scelta' ? c.phase === 'dopo' : c.stage === 'revoca') return 'nuovo';
  return c.renewals?.some((r) => r.stage === stage) ? 'rinnovato' : null;
}

/**
 * Chiave di storage attiva dopo la scelta (o dopo la revoca), con gli stessi criteri dei cookie: scritta per la prima
 * volta in quel momento ('nuovo') o già presente e riscritta con un valore diverso ('rinnovato').
 */
export function storageActivity(st: StorageRecord, stage: 'scelta' | 'revoca'): 'nuovo' | 'rinnovato' | null {
  if (!NON_TECHNICAL.has(st.classification.category)) return null;
  if (stage === 'scelta' ? st.phase === 'dopo' : st.stage === 'revoca') return 'nuovo';
  return st.renewals?.some((r) => r.stage === stage) ? 'rinnovato' : null;
}

/** Chiave di storage scritta prima della scelta, ancora presente dopo e non riscritta: rimasta nel browser. */
export const storageResidual = (st: StorageRecord) => st.phase === 'prima' && !!st.presentAfterChoice && NON_TECHNICAL.has(st.classification.category) && !storageActivity(st, 'scelta');

/** Descrizione breve di una chiave di storage: archivio e nome. */
export const storageLabel = (st: StorageRecord) => `${st.kind} ${st.key}`;

/**
 * Pagine di un gruppo di richieste: quelle che ospitano il contenuto che le ha inviate e, a parte, quelle da cui
 * sono partite richieste all'uscita (es. evento inviato da un video incorporato mentre si passa alla pagina successiva).
 */
export function pagesOf(reqs: RequestRecord[]): { pages: string[]; exitLine: string | null } {
  const pages = [...new Set(reqs.map((r) => r.pageUrl))];
  const exits = groupBy(reqs.filter((r) => r.sentOnExit), (r) => r.pageUrl);
  const exitLine = exits.size
    ? `Invii all'uscita dalla pagina (inviati mentre si passava alla pagina successiva, attribuiti alla pagina che ospita il contenuto): ${[...exits].map(([p, l]) => `${p} (${nReq(l.length)})`).join(', ')}`
    : null;
  return { pages, exitLine };
}

/**
 * Fornitore canonico: lo stesso fornitore con nomi diversi nelle fonti conta una volta. I cookie del lettore YouTube
 * sono "Youtube" in Open Cookie Database, le sue richieste sono "Google" nell'elenco dei domini: è lo stesso
 * contenuto incorporato e lo stesso fornitore.
 */
const VENDOR_ALIASES: [RegExp, string][] = [
  [/^you ?tube$/i, 'Google'],
  // stessa azienda con nomi diversi nelle fonti (elenco dei domini, Open Cookie Database, dominio del cookie): senza un nome
  // solo avrebbe due schede
  [/^comscore$/i, 'Comscore'],
  [/^content ?square$/i, 'Contentsquare'],
  [/^media ?math$/i, 'MediaMath'],
  [/^hubspot$/i, 'HubSpot'],
  [/^the ?trade ?desk$/i, 'The Trade Desk'],
  [/^\.?(openx|([\w-]+\.)*openx\.net)$/i, 'OpenX'],
  [/^\.?(bidswitch|([\w-]+\.)*bidswitch\.net)$/i, 'BidSwitch'],
  [/^\.?(loopme|([\w-]+\.)*loopme\.me)$/i, 'LoopMe'],
  [/^(smart ?adserver|equativ)$/i, 'Equativ'],
  [/^(casale media|index exchange)$/i, 'Index Exchange'],
  [/^ab ?tasty$/i, 'AB Tasty'],
  [/^(rapleaf|liveramp)$/i, 'LiveRamp'],
];
export function canonicalVendor(name: string): string {
  for (const [re, v] of VENDOR_ALIASES) if (re.test(name.trim())) return v;
  return name;
}
export const cookieVendor = (c: CookieRecord) => canonicalVendor(c.classification.platform ?? c.domain);
export const storageVendor = (st: StorageRecord) => canonicalVendor(st.classification.platform ?? st.origin);
/**
 * Fornitore di una richiesta: il contenuto incorporato che riunisce tutto ciò che parte dal suo documento (es.
 * "Spotify (contenuto incorporato)", anche per Sentry caricato dal lettore); altrimenti quello del dominio, oppure il
 * contenuto incorporato da cui parte se è dello stesso fornitore (es. il log di Google inviato dal widget di Google Calendar → "Google Calendar (contenuti incorporati)").
 */
export const requestVendor = (r: Req) =>
  r.embedGroup && r.embed ? r.embed : canonicalVendor(r.embed && r.embed !== r.tracker!.company && canonicalVendor(r.embed).startsWith(canonicalVendor(r.tracker!.company)) ? r.embed : r.tracker!.company);

/** Riga dei dettagli: da quale contenuto incorporato partono le richieste (documento dell'iframe). */
export function embedLine(rs: Req[]): string | null {
  const docs = [...new Set(rs.map((r) => r.frameUrl).filter((x): x is string => !!x).map((u) => {
    try {
      const x = new URL(u);
      return x.origin + x.pathname;
    } catch {
      return u;
    }
  }))];
  if (!docs.length) return null;
  const all = rs.every((r) => r.frameUrl);
  return `Inviate ${all ? 'da' : 'in parte da'} contenuti incorporati nella pagina (iframe): ${docs.slice(0, 3).join(', ')}${docs.length > 3 ? ` e altri ${docs.length - 3}` : ''}`;
}

const CONTAINER_IDS: [RegExp, string][] = [
  [/\bGTM-[A-Z0-9]{4,}\b/g, 'contenitore Google Tag Manager'],
  [/\bG-[A-Z0-9]{6,}\b/g, 'misurazione Google Analytics 4'],
  [/\bGT-[A-Z0-9]{4,}\b/g, 'tag Google'],
  [/\bAW-\d{6,}\b/g, 'conversioni Google Ads'],
  [/\bUA-\d{4,}-\d+\b/g, 'proprietà Universal Analytics'],
];

/**
 * Riga dei dettagli: identificativi di contenitore o di misurazione che compaiono nell'indirizzo delle richieste
 * (es. il contenitore GTM che carica lo strumento). È ciò che si legge nell'indirizzo, non l'elenco dei tag del contenitore.
 */
export function containerLine(rs: Req[]): string | null {
  const found = new Map<string, string>();
  for (const r of rs) {
    let url = r.url;
    try {
      url = decodeURIComponent(r.url);
    } catch {
      /* indirizzo non decodificabile: si legge com'è */
    }
    // anche negli script all'origine della richiesta (es. gtm.js?id=GTM-… che ha caricato lo strumento)
    for (const u of [url, ...(r.initiator?.scripts ?? [])]) for (const [re, what] of CONTAINER_IDS) for (const m of u.matchAll(re)) found.set(m[0], what);
  }
  if (!found.size) return null;
  const list = [...found].slice(0, 6).map(([id, what]) => `${id} (${what})`);
  return `Identificativi nell'indirizzo delle richieste: ${list.join(', ')}${found.size > 6 ? ` e altri ${found.size - 6}` : ''}`;
}

/**
 * Riga dei dettagli: script che hanno avviato le richieste (colonna «Initiator» degli strumenti per sviluppatori), i più
 * frequenti, con la catena fino allo script che li ha caricati (es. lo strumento ← il contenitore di Google Tag Manager).
 */
export function initiatorLine(rs: Req[]): string | null {
  const withInit = rs.filter((r) => r.initiator?.scripts.length);
  if (!withInit.length) return null;
  const chains = new Map<string, number>();
  for (const r of withInit) {
    const i = r.initiator!;
    const head = `${i.scripts[0]}${i.fn ? ` (funzione ${i.fn}${i.line ? `, riga ${i.line}` : ''})` : i.line ? ` (riga ${i.line})` : ''}`;
    const chain = [head, ...i.scripts.slice(1)].join(' ← ');
    const k = i.type === 'parser' ? `inserita nel codice HTML di ${i.scripts[0]}` : chain;
    chains.set(k, (chains.get(k) ?? 0) + 1);
  }
  const top = [...chains].sort((a, b) => b[1] - a[1]).slice(0, 3);
  const partial = withInit.length < rs.length ? ` (origine disponibile per ${withInit.length} richieste su ${rs.length})` : '';
  return `Avviate da (Initiator)${partial}: ${top.map(([k, n]) => `${k}${chains.size > 1 || n > 1 ? ` — ${nReq(n)}` : ''}`).join('; ')}${chains.size > 3 ? `; e ${chains.size === 4 ? '1 altra origine' : `altre ${chains.size - 3} origini`}` : ''}`;
}

/** Righe dei dettagli sull'origine delle richieste: script all'origine, contenuto incorporato (iframe) e identificativi di contenitore. */
export function originLines(rs: Req[]): string[] {
  return [initiatorLine(rs), embedLine(rs), containerLine(rs)].filter((x): x is string => !!x);
}

/**
 * Composizione di un gruppo di richieste: raccolte di dati e script o risorse si contano a parte, così il totale
 * ("partono 8 richieste") e la forza della prova ("4 richieste di raccolta") non sembrano in contraddizione.
 */
export function requestBreakdown(rs: Req[]): string {
  const col = rs.filter((r) => requestEvidenceLevel([r]) === 'raccolta').length;
  const res = rs.length - col;
  if (!rs.length) return '';
  if (col && res) return ` (${col} di raccolta dati, ${res} di script o risorse)`;
  if (col) return col === 1 ? ' (di raccolta dati)' : ' (tutte di raccolta dati)';
  return res === 1 ? ' (script o risorsa, nessuna raccolta di dati)' : ' (solo script o risorse, nessuna raccolta di dati)';
}

/** Richieste di raccolta in un gruppo, per la forza della prova ("inoltre dati inviati"). */
export const collectedCount = (rs: Req[]) => rs.filter((r) => requestEvidenceLevel([r]) === 'raccolta').length;

/**
 * Ripetibilità, una sola fonte. Momenti rispetto alla scelta sul banner, definiti come nelle regole di tracciamento:
 * - prima: fase "prima" di tutte le sessioni del sito (qualsiasi scenario: la fase prima della scelta c'è in tutte);
 * - rifiuta / chiudi / personalizza / accetta: fase "dopo" delle sessioni dello scenario in cui la scelta è stata eseguita;
 * - revoca: fase "revoca" delle sessioni con revoca eseguita.
 * La usano la Mappa (cellFor), le schede (ripetibilità dei rilievi) e i fatti principali (solidità della prova).
 */
export type RepeatMoment = 'prima' | 'rifiuta' | 'chiudi' | 'personalizza' | 'accetta' | 'revoca';

/** Momento descritto da una regola di tracciamento. */
export const RULE_MOMENT: Readonly<Record<string, RepeatMoment>> = {
  'cookie-prima-del-consenso': 'prima',
  'richiesta-tracker-prima-del-consenso': 'prima',
  'attivazione-dopo-rifiuto': 'rifiuta',
  'attivazione-dopo-chiusura': 'chiudi',
  'personalizzazione-non-rispettata': 'personalizza',
  'attivazione-dopo-revoca': 'revoca',
};

export const LEVEL_RANK: Readonly<Record<EvidenceLevel, number>> = { risorsa: 1, raccolta: 2, identificativo: 3 };
export const maxLevel = (a: EvidenceLevel | null, b: EvidenceLevel | null): EvidenceLevel | null => (!a ? b : !b ? a : LEVEL_RANK[a] >= LEVEL_RANK[b] ? a : b);

/**
 * Sessione automatica ripetuta: tutte tranne la navigazione manuale (fatta una volta, da una persona). Il percorso
 * registrato si rigioca in automatico in ogni ripetizione e conta come le altre sessioni automatiche.
 */
export const isRepeatedSession = (s: SessionResult) => !s.manual || !!s.manual.repeated;

/** Sessioni di un sito in cui il momento è osservabile. */
export function momentSessions(sessions: SessionResult[], site: string, moment: RepeatMoment): SessionResult[] {
  return sessions.filter(
    (s) =>
      s.site === site &&
      !s.blocked &&
      !s.unreachable &&
      (moment === 'prima' ? true : moment === 'revoca' ? s.scenario === 'revoca' && s.revocation?.outcome === 'eseguita' : s.scenario === moment && s.interaction.outcome === 'eseguito'),
  );
}

/** Ping di Google Consent Mode con ad_storage negato (gcs G10x): dati inviati senza cookie pubblicitari. */
export const isAdStorageDenied = (r: RequestRecord) => /^G10[01-]$/.test(r.consentParams?.gcs ?? '');

export interface ToolActivity {
  level: EvidenceLevel;
  /** Dati inviati solo come ping di Consent Mode con ad_storage negato, senza identificativi. */
  consentModeOnly: boolean;
  /** Richieste di raccolta dati, anche insieme a un identificativo (es. cookie scritto e dati inviati). */
  dataSent: boolean;
  /** Le richieste di raccolta sono tutte ping di Consent Mode con ad_storage negato. */
  dataConsentModeOnly: boolean;
}

/**
 * Attività di ogni strumento in una sessione e in un momento, con il livello di prova, con gli stessi criteri delle
 * regole: cookie e chiavi di storage non tecnici; richieste a tracker non tecnici, esclusi i
 * ping di Consent Mode con consenso negato. `residual`: dopo la scelta, solo i cookie e le chiavi di storage scritti prima e non riscritti.
 */
export function toolActivity(s: SessionResult, moment: RepeatMoment, o: { residual?: boolean } = {}): Map<string, ToolActivity> {
  const out = new Map<string, { level: EvidenceLevel; cm: boolean[] }>();
  const allowed = (c: Category) => NON_TECHNICAL.has(c) && (moment !== 'personalizza' || c !== 'statistica');
  const add = (tool: string, level: EvidenceLevel, cm?: boolean) => {
    const e = out.get(tool) ?? { level, cm: [] as boolean[] };
    e.level = maxLevel(e.level, level)!;
    if (cm != null) e.cm.push(cm);
    out.set(tool, e);
  };
  if (o.residual) {
    for (const c of s.cookies) if (c.phase === 'prima' && c.presentAfterChoice && allowed(c.classification.category) && !cookieActivity(c, 'scelta')) add(cookieVendor(c), 'identificativo');
    for (const st of s.storage ?? []) if (storageResidual(st) && allowed(st.classification.category)) add(storageVendor(st), 'identificativo');
  } else {
    const cookieIn = (c: CookieRecord) =>
      moment === 'prima' ? c.phase === 'prima' : moment === 'revoca' ? !!cookieActivity(c, 'revoca') : moment === 'personalizza' ? c.phase === 'dopo' : !!cookieActivity(c, 'scelta');
    for (const c of s.cookies) if (allowed(c.classification.category) && cookieIn(c)) add(cookieVendor(c), 'identificativo');
    // chiavi di storage con gli stessi criteri dei cookie
    const storageIn = (st: StorageRecord) =>
      moment === 'prima' ? st.phase === 'prima' : moment === 'revoca' ? !!storageActivity(st, 'revoca') : moment === 'personalizza' ? st.phase === 'dopo' : !!storageActivity(st, 'scelta');
    for (const st of s.storage ?? []) if (allowed(st.classification.category) && storageIn(st)) add(storageVendor(st), 'identificativo');
    const reqIn = (r: RequestRecord) => (moment === 'prima' ? r.phase === 'prima' : moment === 'revoca' ? r.stage === 'revoca' : r.phase === 'dopo');
    const reqs = s.requests.filter((r) => r.tracker && allowed(r.tracker.category) && !isConsentModeDeniedPing(r) && reqIn(r));
    for (const [tool, rs] of groupBy(reqs, requestVendor)) {
      const level = requestEvidenceLevel(rs);
      add(tool, level, level === 'raccolta' ? rs.filter((r) => requestEvidenceLevel([r]) === 'raccolta').every(isAdStorageDenied) : undefined);
    }
  }
  return new Map(
    [...out].map(([k, e]) => {
      const dataSent = e.cm.length > 0;
      const dataConsentModeOnly = dataSent && e.cm.every(Boolean);
      return [k, { level: e.level, consentModeOnly: e.level === 'raccolta' && dataConsentModeOnly, dataSent, dataConsentModeOnly }];
    }),
  );
}

export interface RepeatsInfo {
  /** Ripetizioni automatiche in cui compare il livello `level` (o più forte), su quelle eseguite. */
  seen: number;
  of: number;
  /** Sessioni automatiche con il livello, su quelle del momento. */
  sessions: { n: number; m: number };
  /** Livello di prova a cui si riferisce il conteggio: quello richiesto o, senza richiesta, il più forte osservato. */
  level: EvidenceLevel | null;
  /** Livello più forte nelle sessioni automatiche e in quante ripetizioni compare. */
  autoLevel: EvidenceLevel | null;
  autoSeen: number;
  /** Livello più forte nelle navigazioni manuali. */
  manualLevel: EvidenceLevel | null;
  /** Il livello compare solo nelle sessioni manuali, in nessuna ripetizione automatica. */
  manualOnly: boolean;
  /** Al livello indicato, i dati inviati sono solo ping di Consent Mode con ad_storage negato (gcs G10x). */
  consentModeOnly: boolean;
  /** Nessuna sessione in cui il momento sia osservabile. */
  unverifiable: boolean;
  /**
   * Ripetizioni automatiche in cui lo strumento invia dati (richieste di raccolta), anche quando l'identificativo
   * non c'è: un identificativo visto in 1 su 3 può accompagnare dati inviati in 3 su 3.
   */
  dataSeen: number;
  /** I dati inviati nelle ripetizioni sono tutti ping di Consent Mode con ad_storage negato. */
  dataConsentModeOnly: boolean;
}

/**
 * Nel momento dato, lo strumento ha ricevuto ping di Consent Mode con tutto il consenso negato? Non sono attività
 * (toolActivity li esclude, hanno la loro regola), ma "non osservato" sarebbe falso.
 */
export function deniedPingsFor(sessions: SessionResult[], site: string, match: (tool: string) => boolean, moment: RepeatMoment): boolean {
  return momentSessions(sessions, site, moment).some((s) =>
    s.requests.some(
      (r) => r.tracker && isConsentModeDeniedPing(r) && (moment === 'prima' ? r.phase === 'prima' : moment === 'revoca' ? r.stage === 'revoca' : r.phase === 'dopo') && match(requestVendor(r)),
    ),
  );
}

/**
 * Ripetibilità di uno strumento (o di un'azienda, con una funzione di confronto) su un sito in un momento. Una
 * ripetizione conta solo se in una sua sessione compare il livello di prova richiesto (`atLeast`) o uno più forte.
 */
export function repeatsFor(
  sessions: SessionResult[],
  site: string,
  vendor: string | ((tool: string) => boolean),
  moment: RepeatMoment,
  o: { atLeast?: EvidenceLevel; repetitions?: number; residual?: boolean } = {},
): RepeatsInfo {
  const match = typeof vendor === 'string' ? (t: string) => canonicalVendor(t) === canonicalVendor(vendor) : vendor;
  const list = momentSessions(sessions, site, moment).map((s) => {
    const mine = [...toolActivity(s, moment, { residual: o.residual })].filter(([tool]) => match(tool)).map(([, a]) => a);
    const level = mine.reduce<EvidenceLevel | null>((a, x) => maxLevel(a, x.level), null);
    const data = mine.filter((a) => a.dataSent);
    return { s, level, cm: level === 'raccolta' && mine.filter((a) => a.level === 'raccolta').every((a) => a.consentModeOnly), data: data.length > 0, dataCm: data.length > 0 && data.every((a) => a.dataConsentModeOnly) };
  });
  const auto = list.filter((x) => isRepeatedSession(x.s));
  const manual = list.filter((x) => !isRepeatedSession(x.s));
  const rep = (s: SessionResult) => s.repeat ?? 1;
  const autoLevel = auto.reduce<EvidenceLevel | null>((a, x) => maxLevel(a, x.level), null);
  const manualLevel = manual.reduce<EvidenceLevel | null>((a, x) => maxLevel(a, x.level), null);
  const level = o.atLeast ?? autoLevel ?? manualLevel;
  const reach = (l: EvidenceLevel | null, min: EvidenceLevel | null) => !!l && !!min && LEVEL_RANK[l] >= LEVEL_RANK[min];
  const hit = auto.filter((x) => reach(x.level, level));
  const of = auto.length ? Math.max(o.repetitions ?? 0, new Set(auto.map((x) => rep(x.s))).size) : 0;
  const seen = new Set(hit.map((x) => rep(x.s))).size;
  const atLevel = [...hit, ...manual.filter((x) => reach(x.level, level))];
  return {
    seen,
    of,
    sessions: { n: hit.length, m: auto.length },
    level,
    autoLevel,
    autoSeen: new Set(auto.filter((x) => reach(x.level, autoLevel)).map((x) => rep(x.s))).size,
    manualLevel,
    manualOnly: seen === 0 && reach(manualLevel, level),
    consentModeOnly: level === 'raccolta' && atLevel.length > 0 && atLevel.every((x) => x.level === 'raccolta' && x.cm),
    unverifiable: !list.length,
    dataSeen: new Set(auto.filter((x) => x.data).map((x) => rep(x.s))).size,
    dataConsentModeOnly: auto.some((x) => x.data) && auto.filter((x) => x.data).every((x) => x.dataCm),
  };
}
