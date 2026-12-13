import type { BrowserContext, Frame, Page, Request, Response } from 'playwright';
import { createHash } from 'node:crypto';
import type { Classifier } from '../classify/classifier.js';
import type { CookieRecord, Phase, RequestRecord, Stage, StorageRecord } from '../types.js';
import { hostOf, type PartyResolver } from '../util/domains.js';
import { readableFrame } from '../cmp/dom.js';
import { preview, withTimeout } from '../util/misc.js';

/** Attesa massima per leggere lo storage di un frame. */
const FRAME_TIMEOUT_MS = 5000;
/**
 * Fotografia subito prima della scelta o della revoca: tempi massimi della lettura dei frame, della seconda lettura (solo
 * se un frame non ha risposto) e dei cookie. Nel caso peggiore il clic ritarda della somma (3 s).
 */
const BEFORE_FRAMES_MS = 1000;
const BEFORE_AGAIN_MS = 500;
const BEFORE_COOKIES_MS = 1500;
/** Scarto massimo tra l'evento del protocollo di Chromium e quello di Playwright per la stessa richiesta. */
const INITIATOR_MATCH_MS = 5000;

interface CdpCallFrame {
  url: string;
  functionName: string;
  lineNumber: number;
}
interface CdpStack {
  callFrames: CdpCallFrame[];
  parent?: CdpStack;
}
interface CdpRequestWillBeSent {
  request: { url: string };
  initiator: { type: string; url?: string; lineNumber?: number; stack?: CdpStack };
}

/** Indirizzo di uno script per il rapporto: dati personali mascherati, lunghezza contenuta. */
const scriptUrl = (u: string) => {
  const m = maskPii(u);
  return m.length > 160 ? `${m.slice(0, 159)}…` : m;
};

/**
 * Riassunto dell'«Initiator» di Chromium: tipo e script coinvolti, dal più interno (quello che ha inviato la richiesta)
 * al più esterno (es. il contenitore di Google Tag Manager che lo ha caricato). Solo script con un indirizzo http(s).
 */
export function summarizeInitiator(init: CdpRequestWillBeSent['initiator'] | undefined): RequestRecord['initiator'] | undefined {
  if (!init) return undefined;
  const frames: CdpCallFrame[] = [];
  for (let st: CdpStack | undefined = init.stack; st && frames.length < 50; st = st.parent) frames.push(...st.callFrames);
  const scripts: string[] = [];
  let first: { fn?: string; line?: number } | undefined;
  for (const f of frames) {
    if (!/^https?:/.test(f.url)) continue;
    if (!first) first = { ...(f.functionName ? { fn: f.functionName } : {}), line: f.lineNumber + 1 };
    const u = scriptUrl(f.url);
    if (!scripts.includes(u)) scripts.push(u);
    if (scripts.length >= 4) break;
  }
  if (!scripts.length && init.url && /^https?:/.test(init.url)) {
    scripts.push(scriptUrl(init.url));
    if (init.lineNumber != null) first = { line: init.lineNumber + 1 };
  }
  if (!scripts.length) return undefined;
  return { type: init.type, scripts, ...(first?.fn ? { fn: first.fn } : {}), ...(first?.line ? { line: first.line } : {}) };
}
import { detectPii, maskPii, maskValue, personalNameTerm } from '../util/pii.js';
import { SENTRY_INGEST } from '../classify/enrich.js';

/** Parametri di consenso nelle richieste Google e IAB, utili come evidenza. */
const CONSENT_PARAMS = ['gcs', 'gcd', 'npa', 'dma', 'dma_cps', 'gdpr', 'gdpr_consent', 'us_privacy', 'pscd'];

/** Endpoint di raccolta noti: se compaiono su un dominio proprio indicano probabile tagging lato server. */
const SERVER_SIDE_PATHS: { re: RegExp; label: string }[] = [
  { re: /\/g\/collect\b/, label: 'endpoint GA4 (/g/collect)' },
  { re: /\/j\/collect\b|\/r\/collect\b/, label: 'endpoint Universal Analytics (/j/collect)' },
  { re: /\/mp\/collect\b/, label: 'Measurement Protocol (/mp/collect)' },
  { re: /\/gtm\.js\b/, label: 'Google Tag Manager servito da dominio proprio (/gtm.js)' },
  { re: /\/gtag\/js\b/, label: 'gtag.js servito da dominio proprio' },
  { re: /\/collect\b.*[?&]tid=/, label: 'endpoint di raccolta con parametro tid' },
];

/**
 * Raccoglie richieste, cookie e storage di un contesto browser, marcando ogni elemento
 * con la fase (prima/dopo la scelta sul banner) e la pagina su cui è comparso.
 */
/** Tipi di dato personale riconosciuti in un valore (per forma o per nome); i dati di prova sono segnati come tali. */
function piiKindsOf(name: string, value: string): { piiKinds?: string[] } {
  const kinds = [...new Set(detectPii(`${name}=${value}`).map((h) => (h.test ? `${h.kind} (dato di prova)` : h.kind)))];
  return kinds.length ? { piiKinds: kinds } : {};
}

/** Inizio di una lettura di cookie o storage. */
interface ReadStart {
  seq: number;
  moment: number;
  epoch: number;
}

export class Collector {
  phase: Phase = 'prima';
  stage: Stage = 'caricamento';
  choiceEpoch: number | null = null;
  private stageBeforeChoice: Stage = 'caricamento';
  currentUrl = '';
  readonly requests: (RequestRecord & { epoch: number; rawUrl: string })[] = [];
  private readonly cookies = new Map<string, CookieRecord>();
  /** Ultimo valore e scadenza visti per ogni cookie: un cambiamento dopo la scelta è una nuova scrittura. */
  private readonly cookieState = new Map<string, string>();
  private readonly storage = new Map<string, StorageRecord>();
  /** Impronta dell'ultimo valore visto per ogni chiave di storage (il valore non si conserva): un cambiamento dopo la scelta è una nuova scrittura. */
  private readonly storageState = new Map<string, string>();
  private readonly byRequest = new WeakMap<Request, RequestRecord>();
  private seq = 0;
  /** Documento principale caricato in ogni scheda (aggiornato al commit della navigazione). */
  private readonly committedTop = new WeakMap<Page, string>();
  /** Per ogni iframe, il documento principale che lo ospitava quando è stato caricato. */
  private readonly frameTop = new WeakMap<Frame, string>();
  /** Navigazione della pagina principale avviata e non ancora confermata: il documento corrente sta per uscire. */
  private navPending = false;
  /**
   * Visite di pagina della sessione, nell'ordine: indirizzo, inizio del caricamento e prima interazione simulata
   * (mouse o rotella). Il momento "al caricamento" / "dopo lo scroll" si misura rispetto alla pagina in cui avviene.
   */
  readonly visits: { url: string; at: string; interactionAt?: string }[] = [];
  /** Stadio della pagina che si sta lasciando: gli invii all'uscita appartengono a quella pagina, non alla nuova. */
  private leavingStage: Stage = 'caricamento';

  constructor(
    private readonly context: BrowserContext,
    private readonly party: PartyResolver,
    private readonly classifier: Classifier,
  ) {
    for (const p of context.pages()) this.watch(p);
    context.on('page', (p) => this.watch(p));
    context.on('request', (r) => this.onRequest(r));
    context.on('requestfailed', (req) => {
      const rec = this.byRequest.get(req);
      if (rec) rec.failure = req.failure()?.errorText ?? 'errore sconosciuto';
    });
    context.on('response', (res) => {
      const rec = this.byRequest.get(res.request());
      if (rec) rec.status = res.status();
      this.noteSetCookie(res);
    });
  }

  /**
   * Scritture di cookie viste nelle intestazioni Set-Cookie delle risposte, per nome: dicono il momento esatto della
   * scrittura. I cookie si leggono a intervalli (dopo ogni pagina): senza questo, un cookie scritto poco prima della
   * scelta e letto dopo risulterebbe "dopo la scelta". Non aggiungono cookie: un Set-Cookie può essere rifiutato dal
   * browser, quindi conta solo ciò che il browser ha davvero memorizzato.
   */
  private readonly setCookieSeen = new Map<string, { epoch: number; domain: string; phase: Phase; stage: Stage; url: string }[]>();
  /** Inizio della lettura precedente: una scrittura più vecchia riguarda un cookie che allora non c'era già più. */
  private prevSnapshotEpoch = 0;

  /** Aumenta a ogni scelta o revoca: una lettura iniziata prima e finita dopo non si sa a quale momento appartenga. */
  private moment = 0;
  private readSeq = 0;
  /** Ultima lettura registrata per ogni fonte (i cookie, o lo storage di un'origine). */
  private readonly lastRead = new Map<string, number>();

  private startRead(): ReadStart {
    return { seq: ++this.readSeq, moment: this.moment, epoch: Date.now() };
  }

  /**
   * Le fotografie possono sovrapporsi (quella periodica della navigazione manuale, quella prima della scelta). La lettura
   * a cavallo di una scelta o di una revoca si scarta: il suo contenuto non è attribuibile né a prima né a dopo. Di quella
   * superata da una più recente valgono solo gli elementi mai visti: il confronto dei valori farebbe sembrare riscritto un
   * valore vecchio.
   */
  private readOutcome(source: string, start: ReadStart): 'valida' | 'superata' | 'scartata' {
    if (start.moment !== this.moment) return 'scartata';
    if (start.seq < (this.lastRead.get(source) ?? 0)) return 'superata';
    this.lastRead.set(source, start.seq);
    return 'valida';
  }

  /** Numero della scheda: sessionStorage è separato per scheda, anche sulla stessa origine. */
  private readonly tabs = new WeakMap<Page, number>();
  private tabCount = 0;
  private tabOf(f: Frame): number {
    const p = f.page();
    if (!this.tabs.has(p)) this.tabs.set(p, ++this.tabCount);
    return this.tabs.get(p)!;
  }

  /** Risposte di cui si attendono ancora le intestazioni: un annullamento nel frattempo deve valere anche per loro. */
  private readonly pendingWrites = new Set<{ phase: Phase; stage: Stage; epoch: number }>();
  private *cookieWrites() {
    yield* this.pendingWrites;
    for (const list of this.setCookieSeen.values()) yield* list;
  }

  private noteSetCookie(res: Response) {
    if (this.paused) return;
    const epoch = Date.now();
    const url = this.currentUrl;
    let host: string;
    try {
      host = new URL(res.url()).hostname.toLowerCase();
    } catch {
      return;
    }
    const write = { epoch, phase: this.phase, stage: this.stage };
    this.pendingWrites.add(write);
    void res
      .headerValues('set-cookie')
      .then((values) => {
        for (const v of values) {
          const name = v.slice(0, Math.max(0, v.indexOf('='))).trim();
          if (!name) continue;
          const lower = v.toLowerCase();
          // cancellazioni (scadenza nel passato): non sono scritture
          if (/;\s*max-age=\s*(0|-\d+)\s*(;|$)/.test(lower)) continue;
          const exp = /;\s*expires=([^;]+)/.exec(lower)?.[1];
          if (exp && Date.parse(exp) < epoch) continue;
          const domain = (/;\s*domain=\.?([^;\s]+)/.exec(lower)?.[1] ?? host).replace(/\.$/, '');
          const list = this.setCookieSeen.get(name) ?? [];
          list.push({ ...write, domain, url });
          this.setCookieSeen.set(name, list);
        }
      })
      .catch(() => {
        // risposta non più disponibile (pagina chiusa): resta il momento della lettura
      })
      .finally(() => this.pendingWrites.delete(write));
  }

  /**
   * Script che ha avviato ogni richiesta (la colonna «Initiator» degli strumenti per sviluppatori), letto dal protocollo
   * di Chromium per indirizzo completo. Si abbina alle richieste in `results()`, nell'ordine e con un margine di tempo:
   * le due fonti di eventi sono indipendenti. Solo la pagina principale e gli iframe dello stesso processo; con un
   * browser diverso da Chromium l'origine resta non disponibile.
   */
  private readonly initiators = new Map<string, { epoch: number; init: NonNullable<RequestRecord['initiator']> }[]>();

  private async watchInitiators(p: Page) {
    try {
      const cdp = await this.context.newCDPSession(p);
      cdp.on('Network.requestWillBeSent', (e: CdpRequestWillBeSent) => {
        if (this.paused) return;
        const init = summarizeInitiator(e.initiator);
        if (!init) return;
        const list = this.initiators.get(e.request.url) ?? [];
        list.push({ epoch: Date.now(), init });
        this.initiators.set(e.request.url, list);
      });
      await cdp.send('Network.enable');
    } catch {
      // browser senza protocollo Chromium o pagina già chiusa: l'origine delle richieste resta non disponibile
    }
  }

  private readonly initiatorSetup: Promise<void>[] = [];
  /** Attende che la lettura dell'origine delle richieste sia attiva sulle schede aperte (da chiamare prima della prima visita). */
  async ready() {
    await Promise.all(this.initiatorSetup);
  }

  private watch(p: Page) {
    this.initiatorSetup.push(this.watchInitiators(p));
    p.on('framenavigated', (f) => {
      if (f === p.mainFrame()) {
        this.committedTop.set(p, f.url());
        this.navPending = false;
      } else this.frameTop.set(f, p.mainFrame().url());
    });
  }

  /** Inizio di una navigazione della pagina principale verso `url`: fino al commit il documento corrente è in uscita. */
  beginNavigation(url: string) {
    this.navPending = true;
    this.currentUrl = url;
    this.leavingStage = this.stage;
    // Pagina nuova, nessuna interazione ancora: prima della scelta si torna "al caricamento" (lo scroll o l'apertura
    // delle preferenze della pagina precedente non valgono per questa). Dopo la scelta o la revoca lo stadio resta quello.
    if (this.phase === 'prima' && (this.stage === 'scroll' || this.stage === 'preferenze')) this.stage = 'caricamento';
    this.visits.push({ url: maskPii(url), at: new Date().toISOString() });
  }

  /** Navigazione non riuscita: nessun documento in uscita. */
  endNavigation() {
    this.navPending = false;
  }

  /**
   * Pagina che ospita il contenuto che ha generato la richiesta (letta al momento della richiesta, dal frame) e, se
   * la richiesta parte da un documento che si sta lasciando (pagehide/unload, o tra l'inizio della navigazione e il
   * commit della nuova pagina), la pagina da cui si esce.
   */
  private origin(r: Request): { page: string | null; exit: boolean; frameUrl?: string } {
    let f: Frame;
    try {
      f = r.frame();
    } catch {
      return { page: null, exit: false }; // service worker
    }
    const p = f.page();
    const committed = this.committedTop.get(p);
    const isMain = f === p.mainFrame();
    const isNav = r.isNavigationRequest();
    // la richiesta che carica la nuova pagina principale appartiene alla nuova pagina
    if (isMain && isNav) return { page: null, exit: false };
    const top = isMain ? committed : (this.frameTop.get(f) ?? committed);
    if (!top || !/^https?:/.test(top)) return { page: null, exit: false };
    const exit = f.isDetached() || (!!committed && top !== committed) || (this.navPending && top === committed);
    const doc = isMain ? '' : f.url();
    return { page: top, exit, ...(/^https?:/.test(doc) ? { frameUrl: doc } : {}) };
  }

  markChoice() {
    if (this.choiceEpoch !== null) return;
    this.phase = 'dopo';
    this.stageBeforeChoice = this.stage;
    this.stage = 'scelta';
    this.choiceEpoch = Date.now();
    this.moment++;
  }

  /**
   * Da attendere subito prima del clic che esprime la scelta: fotografa cookie e storage e, senza altre attese, segna la
   * scelta. Senza la fotografia, ciò che uno script ha scritto dopo l'ultima lettura si vedrebbe solo dopo il clic e
   * sembrerebbe "dopo la scelta". Non fallisce e non si blocca: ritorna ciò che non è stato possibile leggere.
   */
  async beforeChoice(page: Page): Promise<string[]> {
    const missing = await this.snapshotBefore(page);
    this.markChoice();
    return missing;
  }

  /** Revoca del consenso: da qui in poi gli elementi sono "dopo la revoca". */
  revokeEpoch: number | null = null;
  private stageBeforeRevoke: Stage = 'scelta';
  markRevoke() {
    if (this.revokeEpoch !== null) return;
    this.stageBeforeRevoke = this.stage;
    this.stage = 'revoca';
    this.revokeEpoch = Date.now();
    this.moment++;
  }

  /** Come `beforeChoice`, per il clic che ritira il consenso: fino a quel clic il consenso è ancora quello dato. */
  async beforeRevoke(page: Page): Promise<string[]> {
    const missing = await this.snapshotBefore(page);
    this.markRevoke();
    return missing;
  }

  /**
   * Annulla la marcatura di un tentativo di revoca non riuscito: il consenso è ancora quello dato, quindi nulla è "dopo
   * la revoca" e non resta un momento della revoca. Il tentativo successivo la segna di nuovo.
   */
  undoRevoke() {
    if (this.revokeEpoch === null) return;
    const back = this.stageBeforeRevoke;
    for (const r of this.requests) if (r.stage === 'revoca') r.stage = back;
    for (const w of this.cookieWrites()) if (w.stage === 'revoca') w.stage = back;
    for (const x of [...this.cookies.values(), ...this.storage.values()]) {
      if (x.stage === 'revoca') x.stage = back;
      this.undoRenewals(x, 'revoca', x.phase === 'prima' ? back : null);
    }
    this.stage = back;
    this.revokeEpoch = null;
  }

  /** Toglie la riscrittura registrata in uno stadio annullato; con `to`, la riporta a quello stadio se non c'è già. */
  private undoRenewals(x: CookieRecord | StorageRecord, stage: Stage, to: Stage | null) {
    const undone = x.renewals?.find((r) => r.stage === stage);
    if (!undone) return;
    const kept = x.renewals!.filter((r) => r !== undone);
    if (to && !kept.some((r) => r.stage === to)) kept.push({ ...undone, stage: to } as never);
    if (kept.length) x.renewals = kept as never;
    else delete x.renewals;
  }

  /** Primo caricamento di pagina dopo la revoca: le richieste da qui in poi sono raccolta sulle pagine successive. */
  revokeNavEpoch: number | null = null;
  markRevokeNav() {
    this.revokeNavEpoch = Date.now();
  }

  /** Da chiamare prima di scorrere la pagina: se non c'è stata una scelta, si passa allo stadio "scroll". */
  /** Ferma la raccolta: ciò che avviene dopo (es. apertura delle preferenze per l'analisi del banner) non è registrato. */
  paused = false;
  pause() {
    this.paused = true;
  }

  markScroll() {
    const v = this.visits[this.visits.length - 1];
    if (v && !v.interactionAt) v.interactionAt = new Date().toISOString();
    if (this.stage === 'caricamento' || this.stage === 'preferenze') this.stage = 'scroll';
  }

  /**
   * Da attendere subito prima del clic che apre le preferenze del banner: fotografa ciò che c'è già e passa allo stadio
   * "preferenze". Non è una scelta: la fase resta "prima".
   */
  async beforePreferences(page: Page) {
    await this.snapshotBefore(page);
    if (this.phase !== 'prima') return;
    const v = this.visits[this.visits.length - 1];
    if (v && !v.interactionAt) v.interactionAt = new Date().toISOString();
    this.stage = 'preferenze';
  }

  /** Annulla la marcatura se la scelta non è stata eseguita: tutto resta "prima". */
  undoChoice() {
    if (this.choiceEpoch === null) return;
    const since = this.choiceEpoch;
    const back = this.stageBeforeChoice;
    for (const r of this.requests) {
      if (r.epoch >= since) {
        r.phase = 'prima';
        r.stage = back;
      }
    }
    for (const w of this.cookieWrites()) {
      if (w.epoch < since) continue;
      w.phase = 'prima';
      w.stage = back;
    }
    for (const x of [...this.cookies.values(), ...this.storage.values()]) {
      x.phase = 'prima';
      if (Date.parse(x.firstSeenAt) >= since) x.stage = back;
      delete x.presentAfterChoice;
      this.undoRenewals(x, 'scelta', null);
    }
    this.phase = 'prima';
    this.stage = back;
    this.choiceEpoch = null;
  }

  private onRequest(r: Request) {
    if (this.paused) return;
    const url = r.url();
    if (!/^https?:/.test(url)) return;
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return;
    }
    const host = parsed.hostname.toLowerCase();
    const party = this.party.party(host);
    const now = Date.now();
    const rec: RequestRecord & { epoch: number; rawUrl: string } = {
      seq: ++this.seq,
      at: new Date(now).toISOString(),
      epoch: now,
      rawUrl: url,
      msFromChoice: null,
      // dati personali nell'indirizzo: nei dati e nel report solo mascherati (il valore completo resta nel HAR)
      url: maskPii(url),
      host,
      method: r.method(),
      resourceType: r.resourceType(),
      party,
      phase: this.phase,
      stage: this.stage,
      pageUrl: maskPii(this.currentUrl),
      status: null,
    };
    const from = this.origin(r);
    if (from.page) rec.pageUrl = maskPii(from.page);
    if (from.exit) {
      rec.sentOnExit = true;
      // inviata all'uscita dalla pagina precedente: vale il momento di quella pagina (es. dopo lo scroll)
      if (this.navPending && rec.phase === 'prima') rec.stage = this.leavingStage;
    }
    if (this.visits.length) rec.visit = from.exit && this.navPending ? this.visits.length - 2 : this.visits.length - 1;
    if (from.frameUrl) rec.frameUrl = maskPii(from.frameUrl);
    const t = this.classifier.classifyHost(host, parsed.pathname, parsed.search);
    if (t) rec.tracker = { company: t.azienda, category: t.categoria };
    const params: Record<string, string> = {};
    let body = '';
    try {
      body = r.postData() ?? '';
    } catch {
      // corpo binario
    }
    for (const p of CONSENT_PARAMS) {
      const v = parsed.searchParams.get(p) ?? new URLSearchParams(body.split('\n')[0]).get(p);
      if (v !== null && v !== '') params[p] = preview(v, 60);
    }
    if (Object.keys(params).length) rec.consentParams = params;
    // Envelope di Sentry: i tipi degli elementi (righe di intestazione JSON) dicono se c'è una registrazione della sessione
    if (body && SENTRY_INGEST.test(host)) {
      const items = [...new Set([...body.matchAll(/^\{[^\n]*?"type":"([a-z_]+)"/gm)].map((m) => m[1]))];
      if (items.length) rec.envelopeItems = items;
    }
    const pii = detectPii(url, body);
    if (pii.length) rec.pii = pii;
    if (party === 'prima') {
      const hit = SERVER_SIDE_PATHS.find((s) => s.re.test(parsed.pathname + parsed.search));
      if (hit) rec.serverSide = hit.label;
    }
    if (r.serviceWorker()) rec.fromServiceWorker = true;
    this.byRequest.set(r, rec);
    this.requests.push(rec);
  }

  /** Fotografa cookie (inclusi HttpOnly) e storage di tutti i frame, registrando i nuovi elementi. */
  async snapshot(page: Page) {
    if (this.paused) return;
    this.recordCookies(await this.readCookies());
    for (const f of page.frames()) this.recordStorage(await this.readStorage(f, FRAME_TIMEOUT_MS));
  }

  /**
   * Fotografia subito prima di una scelta o di una revoca, entro un tempo massimo. I frame si leggono insieme; se uno non
   * risponde, l'attesa ha reso vecchie le altre letture e si rileggono quelli che rispondono. I cookie per ultimi: sono
   * la prova più importante e la loro lettura è la più vicina al clic. Ritorna ciò che non è stato letto (cookie, pagina
   * principale): quanto scritto lì poco prima del clic può risultare dopo, e va detto.
   */
  async snapshotBefore(page: Page): Promise<string[]> {
    if (this.paused) return [];
    const missing: string[] = [];
    try {
      const all = page.frames();
      const read = async (list: Frame[], ms: number) => {
        const got = await Promise.all(list.map((f) => this.readStorage(f, ms)));
        got.forEach((x) => this.recordStorage(x));
        return list.filter((_, i) => got[i] !== null);
      };
      const alive = await read(all, BEFORE_FRAMES_MS);
      if (alive.length < all.filter(readableFrame).length) await read(alive, BEFORE_AGAIN_MS);
      if (!alive.includes(page.mainFrame())) missing.push('storage della pagina');
    } catch {
      missing.push('storage della pagina');
    }
    try {
      this.recordCookies(await this.readCookies(BEFORE_COOKIES_MS));
    } catch {
      missing.push('cookie');
    }
    return missing;
  }

  private async readCookies(ms?: number) {
    const start = this.startRead();
    const reading = this.context.cookies();
    return { start, list: await (ms ? withTimeout(reading, ms, 'lettura dei cookie') : reading) };
  }

  private recordCookies({ start, list }: Awaited<ReturnType<Collector['readCookies']>>) {
    const outcome = this.readOutcome('cookie', start);
    if (outcome === 'scartata') return;
    const now = new Date(start.epoch).toISOString();
    const since = this.prevSnapshotEpoch;
    if (outcome === 'valida') this.prevSnapshotEpoch = start.epoch;
    for (const c of list) {
      const key = `${c.name}|${c.domain}|${c.path}`;
      const state = `${c.value}|${c.expires}`;
      const known = this.cookies.get(key);
      if (known && outcome === 'superata') continue;
      const prev = this.cookieState.get(key);
      this.cookieState.set(key, state);
      if (known) {
        // Già presente prima della scelta (o, dopo la revoca, scritto durante il consenso): si registra se c'è ancora
        // e se è stato riscritto o rinnovato
        if (this.phase === 'dopo' && (known.phase === 'prima' || (this.stage === 'revoca' && known.stage !== 'revoca'))) {
          if (known.phase === 'prima') known.presentAfterChoice = true;
          if (prev !== undefined && prev !== state && !known.renewals?.some((r) => r.stage === this.stage)) {
            known.renewals = [...(known.renewals ?? []), { stage: this.stage, at: now, url: maskPii(this.currentUrl), expires: c.expires > 0 ? new Date(c.expires * 1000).toISOString() : null }];
          }
        }
        continue;
      }
      // momento della scrittura dall'intestazione Set-Cookie, se la risposta che lo ha scritto è stata vista
      const bare = c.domain.replace(/^\./, '').toLowerCase();
      const written = this.setCookieSeen.get(c.name)?.find((w) => w.epoch >= since && w.domain === bare);
      this.cookies.set(key, {
        name: c.name,
        domain: c.domain,
        path: c.path,
        expires: c.expires > 0 ? new Date(c.expires * 1000).toISOString() : null,
        httpOnly: c.httpOnly,
        secure: c.secure,
        sameSite: c.sameSite,
        party: this.party.party(c.domain),
        phase: written?.phase ?? this.phase,
        stage: written?.stage ?? this.stage,
        firstSeenUrl: maskPii(written?.url ?? this.currentUrl),
        firstSeenAt: written ? new Date(written.epoch).toISOString() : now,
        valuePreview: preview(personalNameTerm(c.name) ? maskValue(c.value) : maskPii(c.value)),
        classification: this.classifier.classifyName(c.name, c.domain),
        ...piiKindsOf(c.name, c.value),
      });
    }
  }

  /** Storage di un frame; null se il frame non ha un documento o non risponde entro il tempo indicato. */
  private async readStorage(f: Frame, ms: number) {
    if (!readableFrame(f)) return null;
    const start = this.startRead();
    // Un frame che non risponde (es. a metà di una navigazione) non deve bloccare la sessione
    return withTimeout(
      f.evaluate(() => {
        const read = (s: Storage) => {
          const out: [string, string][] = [];
          for (let i = 0; i < s.length; i++) {
            const k = s.key(i);
            if (k !== null) out.push([k, s.getItem(k) ?? '']);
          }
          return out;
        };
        try {
          return { origin: location.origin, local: read(localStorage), session: read(sessionStorage) };
        } catch {
          return null;
        }
      }),
      ms,
      'lettura dello storage del frame',
    ).then((data) => ({ start, data, tab: this.tabOf(f) }), () => null);
  }

  private recordStorage(read: Awaited<ReturnType<Collector['readStorage']>>) {
    const data = read?.data;
    if (!read || !data || !data.origin || data.origin === 'null') return;
    const now = new Date(read.start.epoch).toISOString();
    const host = hostOf(data.origin);
    for (const [kind, entries] of [['localStorage', data.local], ['sessionStorage', data.session]] as const) {
      const outcome = this.readOutcome(kind === 'localStorage' ? data.origin : `${data.origin}|${read.tab}`, read.start);
      if (outcome === 'scartata') return;
      for (const [k, v] of entries) {
        const key = `${data.origin}|${kind}|${k}`;
        const state = createHash('sha256').update(v).digest('base64');
        const known = this.storage.get(key);
        if (known && outcome === 'superata') continue;
        const prev = this.storageState.get(key);
        this.storageState.set(key, state);
        if (known) {
          // come per i cookie: già presente prima della scelta (o, nella revoca, scritta durante il consenso), si
          // registra se c'è ancora e se è stata riscritta con un valore diverso
          if (this.phase === 'dopo' && (known.phase === 'prima' || (this.stage === 'revoca' && known.stage !== 'revoca'))) {
            if (known.phase === 'prima') known.presentAfterChoice = true;
            if (prev !== undefined && prev !== state && !known.renewals?.some((r) => r.stage === this.stage)) {
              known.renewals = [...(known.renewals ?? []), { stage: this.stage, at: now, url: maskPii(this.currentUrl) }];
            }
          }
          continue;
        }
        this.storage.set(key, {
          origin: data.origin,
          kind,
          key: k,
          valuePreview: preview(personalNameTerm(k) ? maskValue(v) : maskPii(v)),
          party: this.party.party(host),
          phase: this.phase,
          stage: this.stage,
          firstSeenUrl: maskPii(this.currentUrl),
          firstSeenAt: now,
          classification: this.classifier.classifyName(k, host),
          ...piiKindsOf(k, v),
        });
      }
    }
  }

  results() {
    const choice = this.choiceEpoch;
    const revoke = this.revokeEpoch;
    // origine di ogni richiesta: la prima registrazione non ancora usata con lo stesso indirizzo, entro pochi secondi
    const used = new Set<object>();
    const initiatorOf = (rawUrl: string, epoch: number) => {
      const hit = this.initiators.get(rawUrl)?.find((x) => !used.has(x) && Math.abs(x.epoch - epoch) < INITIATOR_MATCH_MS);
      if (hit) used.add(hit);
      return hit?.init;
    };
    const requests: RequestRecord[] = this.requests.map(({ epoch, rawUrl, ...r }) => ({
      ...r,
      ...((i) => (i ? { initiator: i } : {}))(initiatorOf(rawUrl, epoch)),
      msFromChoice: choice === null ? null : epoch - choice,
      ...(revoke !== null && r.stage === 'revoca' ? { msFromRevoke: epoch - revoke } : {}),
      ...(this.revokeNavEpoch !== null && epoch >= this.revokeNavEpoch ? { afterRevokeNav: true } : {}),
    }));
    return { cookies: [...this.cookies.values()], storage: [...this.storage.values()], requests, visits: this.visits };
  }
}
