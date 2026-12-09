import type { Page } from 'playwright';
import type { BannerConfig } from '../config/schema.js';
import type { InteractionReport, RevocationProbe } from '../types.js';
import { describeElement, frames, waitFor } from './dom.js';
import { PERSONALIZERS, genericPersonalizer } from './personalize.js';
import { findRevokeControl, findRevokeInPage, rejectOnPreferencesPage } from './revoke.js';
import { TEXTS, clickCandidate, heuristicBannerVisible, heuristicChoose, scan } from './heuristic.js';
import { hasManual, manualBannerVisible, manualChoose } from './manual.js';
import { ADAPTERS } from './registry.js';
import type { CmpAdapter, Choice, ChoiceResult } from './types.js';

export async function detectCmps(page: Page): Promise<CmpAdapter[]> {
  const found: CmpAdapter[] = [];
  for (const a of ADAPTERS) if (await a.detect(page).catch(() => false)) found.push(a);
  return found;
}

/**
 * Funzione unica di visibilità del banner, usata prima della scelta, dopo la scelta e alla pagina successiva.
 * Ordine: selettori della configurazione; stato del gestore (`isBannerVisible`, ha la precedenza: un banner chiuso
 * per il gestore ma ancora nel DOM non è visibile); elementi del banner del gestore realmente sullo schermo;
 * infine, solo se nessun gestore ha deciso, il riconoscimento generico.
 */
export async function bannerVisible(page: Page, adapters: CmpAdapter[], banner?: BannerConfig): Promise<boolean> {
  if (banner && (await manualBannerVisible(page, banner))) return true;
  let decided = false;
  for (const a of adapters) {
    const state = a.isBannerVisible ? await a.isBannerVisible(page).catch(() => null) : null;
    if (state === true) return true;
    if (state === false) {
      decided = true;
      continue;
    }
    if (await a.bannerVisible(page).catch(() => false)) return true;
  }
  if (decided) return false;
  return heuristicBannerVisible(page);
}

/** Esito sul banner da riportare dopo la scelta: il fatto osservato, non la sola presenza nel DOM. */
export const bannerOutcome = (visible: boolean) => (visible ? 'banner ancora visibile' : 'banner chiuso');

async function readStates(page: Page, adapters: CmpAdapter[]): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  for (const a of adapters) out[a.id] = await a.consentState(page).catch((e) => ({ errore: String(e) }));
  return out;
}

/**
 * Attende la comparsa del banner (molti CMP lo mostrano dopo qualche secondo),
 * rileva i CMP e restituisce lo stato iniziale. Usato anche nello scenario "nessuna azione".
 */
export async function observeBanner(page: Page, banner: BannerConfig | undefined, waitMs: number) {
  let adapters = await detectCmps(page);
  let visible = await bannerVisible(page, adapters, banner);
  if (!visible) {
    visible = await waitFor(async () => {
      adapters = await detectCmps(page);
      return bannerVisible(page, adapters, banner);
    }, waitMs, 700);
  }
  return { adapters, visible, states: await readStates(page, adapters) };
}

/**
 * Esegue la scelta seguendo l'ordine: selettori manuali (se configurati), pulsanti noti dei CMP
 * rilevati, euristica sui testi, API del CMP. Registra quale metodo ha funzionato e i tentativi falliti.
 */
export async function performChoice(
  page: Page,
  choice: Choice,
  banner: BannerConfig | undefined,
  waitAfterMs: number,
  bannerWaitMs: number,
  /** Chiamata subito prima del primo tentativo: da qui in poi la raccolta è "dopo la scelta". */
  onStart?: () => void,
  /**
   * Ripiego sull'API del gestore se nessun pulsante funziona. Nella revoca è disattivato: la revoca simulata via API
   * è un caso a parte, dichiarato come tale (un utente non può farla), e non deve passare per una revoca dalla pagina.
   */
  allowApi = true,
): Promise<InteractionReport> {
  const { adapters, visible, states: before } = await observeBanner(page, banner, bannerWaitMs);
  onStart?.();
  const attempts: string[] = [];
  let method = 'nessuno';
  let result: ChoiceResult | null = null;
  let usedAdapter: CmpAdapter | null = null;

  const tryStep = async (name: string, fn: () => Promise<ChoiceResult | null>) => {
    if (result?.ok) return;
    try {
      const r = await fn();
      if (!r) return;
      if (r.ok) {
        result = r;
        method = name;
      } else attempts.push(`${name}: ${r.detail}`);
    } catch (e) {
      attempts.push(`${name}: errore ${(e as Error).message.split('\n')[0]}`);
    }
  };

  if (hasManual(banner, choice)) await tryStep('manuale', () => manualChoose(page, banner!, choice));
  const viaAdapters = async (mode: 'click' | 'api') => {
    for (const a of adapters) {
      await tryStep(`adattatore:${a.id}${mode === 'api' ? ' (API)' : ''}`, async () => {
        const r = await a.choose(page, choice, mode);
        if (r?.ok) usedAdapter = a;
        return r;
      });
    }
  };
  await viaAdapters('click');
  await tryStep('euristica', () => heuristicChoose(page, choice));
  // Ultimo ripiego: l'API del CMP. Il report lo indica, perché non equivale a un click dell'utente.
  if (allowApi) await viaAdapters('api');

  const detected = adapters.map((a) => a.name);
  const res = result as ChoiceResult | null;
  if (!res) {
    return {
      method: 'nessuno',
      detectedCmps: detected,
      outcome: visible ? 'non-trovato' : 'non-applicabile',
      layer: null,
      via: null,
      detail: visible
        ? `scelta non eseguita. Tentativi: ${attempts.join(' | ') || 'nessuno'}`
        : `nessun banner visibile. Tentativi: ${attempts.join(' | ') || 'nessuno'}`,
      verification: 'non-applicabile',
      verificationDetail: '',
      consentStateBefore: before,
      bannerVisibleBefore: visible,
      bannerVisibleAfter: null,
    };
  }

  await page.waitForTimeout(waitAfterMs);
  const after = await readStates(page, adapters);
  const stillVisible = await bannerVisible(page, adapters, banner).catch(() => false);

  // Verifica: stato del CMP usato e, se presente, TCF. Una sola incoerenza basta per segnalarla.
  const checks: { by: string; consistent: boolean | null; detail: string }[] = [];
  const toCheck = adapters.filter((a) => a === usedAdapter || a.id === 'tcf' || (!usedAdapter && a.id !== 'tcf'));
  for (const a of toCheck) {
    const c = a.checkConsent(after[a.id], choice);
    checks.push({ by: a.name, ...c });
  }
  const bad = checks.filter((c) => c.consistent === false);
  const good = checks.filter((c) => c.consistent === true);
  let verification: InteractionReport['verification'];
  let verificationDetail: string;
  if (bad.length) {
    verification = 'diverso';
    verificationDetail = bad.map((c) => `${c.by}: ${c.detail}`).join('; ');
  } else if (good.length) {
    verification = 'verificato';
    verificationDetail = good.map((c) => `${c.by}: ${c.detail}`).join('; ');
  } else {
    verification = 'non-verificabile';
    verificationDetail = stillVisible
      ? 'stato del consenso non leggibile e banner ancora visibile dopo il click'
      : 'banner non più visibile, ma stato del consenso non leggibile dal CMP';
  }
  if (verification !== 'non-verificabile') verificationDetail += ` (dopo la scelta: ${bannerOutcome(stillVisible)})`;

  return {
    method,
    detectedCmps: detected,
    outcome: 'eseguito',
    layer: res.layer,
    via: res.via,
    clicked: res.clicked ?? [],
    detail: res.detail + (attempts.length ? ` (tentativi precedenti: ${attempts.join(' | ')})` : ''),
    verification,
    verificationDetail,
    consentStateBefore: before,
    consentStateAfter: after,
    bannerVisibleBefore: visible,
    bannerVisibleAfter: stillVisible,
  };
}

/**
 * Scenario "personalizza": accetta solo la categoria statistica, per i CMP che lo consentono in modo affidabile.
 * Prima con i pulsanti reali, poi (ripiego dichiarato) con l'API del CMP.
 */
export async function performPersonalize(
  page: Page,
  banner: BannerConfig | undefined,
  waitAfterMs: number,
  bannerWaitMs: number,
  onStart?: () => void,
): Promise<InteractionReport> {
  const { adapters, visible, states: before } = await observeBanner(page, banner, bannerWaitMs);
  const detected = adapters.map((a) => a.name);
  const supported = adapters.filter((a) => PERSONALIZERS[a.id]);
  const base: InteractionReport = {
    method: 'nessuno',
    detectedCmps: detected,
    outcome: 'non-applicabile',
    layer: null,
    via: null,
    detail: '',
    verification: 'non-applicabile',
    verificationDetail: '',
    consentStateBefore: before,
    bannerVisibleBefore: visible,
    bannerVisibleAfter: null,
  };
  if (!supported.length) {
    // Nessun personalizzatore dedicato: si prova dall'interfaccia (preferenze → solo statistica → salva)
    if (visible) {
      onStart?.();
      const r = await genericPersonalizer.choose(page, 'click').catch((e: Error) => ({ ok: false, layer: null, via: null, detail: e.message.split('\n')[0] }) as ChoiceResult);
      if (r?.ok) {
        await page.waitForTimeout(waitAfterMs);
        const check = await genericPersonalizer.check(page);
        return {
          ...base,
          method: 'euristica',
          outcome: 'eseguito',
          layer: r.layer,
          via: r.via,
          clicked: r.clicked ?? [],
          detail: `${r.detail}: ${(r.clicked ?? []).join(', poi ')}`,
          verification: check.consistent === null ? 'non-verificabile' : check.consistent ? 'verificato' : 'diverso',
          verificationDetail: check.detail,
          consentStateAfter: await readStates(page, adapters),
          bannerVisibleAfter: await bannerVisible(page, adapters, banner).catch(() => false),
        };
      }
      return { ...base, outcome: 'non-trovato', detail: `scelta per categoria non riuscita dall'interfaccia: ${r?.detail ?? 'nessun risultato'}` };
    }
    return { ...base, detail: 'scenario non eseguibile: nessun banner visibile' };
  }
  onStart?.();
  const attempts: string[] = [];
  for (const mode of ['click', 'api'] as const) {
    for (const a of supported) {
      const r = await PERSONALIZERS[a.id].choose(page, mode).catch((e: Error) => ({ ok: false, layer: null, via: null, detail: e.message.split('\n')[0] }) as ChoiceResult);
      if (!r) continue;
      if (!r.ok) {
        attempts.push(`${a.id} (${mode}): ${r.detail}`);
        continue;
      }
      await page.waitForTimeout(waitAfterMs);
      const check = await PERSONALIZERS[a.id].check(page);
      return {
        ...base,
        method: `adattatore:${a.id}${mode === 'api' ? ' (API)' : ''}`,
        outcome: 'eseguito',
        layer: r.layer,
        via: r.via,
        clicked: r.clicked ?? [],
        detail: `${r.detail}${r.clicked?.length ? `: ${r.clicked.join(', poi ')}` : ''}${attempts.length ? ` (tentativi precedenti: ${attempts.join(' | ')})` : ''}`,
        verification: check.consistent === true ? 'verificato' : check.consistent === false ? 'diverso' : 'non-verificabile',
        verificationDetail: check.detail,
        consentStateAfter: await readStates(page, adapters),
        bannerVisibleAfter: await bannerVisible(page, adapters, banner).catch(() => false),
      };
    }
  }
  return { ...base, outcome: 'non-trovato', detail: `scelta per categoria non riuscita: ${attempts.join(' | ')}` };
}

/**
 * Revoca del consenso dopo l'accettazione, come farebbe un utente: si clicca il link per riaprire le preferenze
 * (di solito nel footer) e si rifiuta nel banner che si apre. Se il link non c'è, si usa l'API del CMP e lo si dichiara.
 */
export async function performRevocation(
  page: Page,
  banner: BannerConfig | undefined,
  waitAfterMs: number,
  bannerWaitMs: number,
  /** Pagina di gestione dei cookie trovata nella sitemap, da usare se nella pagina non c'è un comando. */
  revokePage?: string,
  /** Chiamata subito dopo il clic sul comando della pagina (per fotografare cosa si è aperto). */
  onAfterClick?: () => Promise<void>,
  /**
   * Prima pagina del percorso: se nella pagina corrente il comando manca o non apre nulla, lo si cerca lì (come farebbe
   * un utente che torna alla home) prima della pagina dedicata e dell'API. `leave` e `arrive` delimitano il cambio di
   * pagina, che avviene ancora con il consenso dato: non è "dopo la revoca".
   */
  retry?: { page: string; leave: () => void; arrive: () => void },
): Promise<RevocationOutcome> {
  const probe: { value?: RevocationProbe } = {};
  const res = await performRevocationSteps(page, banner, waitAfterMs, bannerWaitMs, revokePage, probe, onAfterClick, retry);
  return probe.value ? { ...res, probe: probe.value } : res;
}

type RevocationOutcome = {
  outcome: 'eseguita' | 'non-trovata';
  how: string;
  via: 'link' | 'pagina' | 'api' | null;
  probe?: RevocationProbe;
  /** Revoca eseguita con il comando di un'altra pagina (la prima del percorso), dopo che sulla pagina corrente non ha funzionato. */
  otherPage?: string;
};

/** Elementi dell'interfaccia del consenso (finestre, pannelli, contenitori dei gestori) visibili adesso, per nome. */
const CONSENT_UI = '[role="dialog"],[aria-modal="true"],#onetrust-pc-sdk,#onetrust-banner-sdk,#CybotCookiebotDialog,#usercentrics-root,#iubenda-cs-banner,#didomi-host,.cky-consent-container,.cmplz-cookiebanner,[id*="cookie" i],[id*="consent" i],[class*="cookie" i],[class*="consent" i],[class*="privacy-" i]';
async function consentUiSnapshot(page: Page): Promise<string[]> {
  const out = new Set<string>();
  for (const f of frames(page)) {
    const names = await f
      .evaluate((sel) => {
        const found: string[] = [];
        for (const e of Array.from(document.querySelectorAll(sel)).slice(0, 400)) {
          const r = e.getBoundingClientRect();
          const cs = getComputedStyle(e);
          if (r.width * r.height < 8000 || cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') continue;
          if (r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth) continue;
          const cls = String(e.getAttribute('class') ?? '').trim().split(/\s+/)[0];
          found.push(e.id ? `#${e.id}` : `${e.tagName.toLowerCase()}${cls ? `.${cls}` : ''}`);
        }
        return found;
      }, CONSENT_UI)
      .catch(() => [] as string[]);
    for (const n of names) out.add(n);
  }
  return [...out];
}

async function performRevocationSteps(
  page: Page,
  banner: BannerConfig | undefined,
  waitAfterMs: number,
  bannerWaitMs: number,
  revokePage: string | undefined,
  probe: { value?: RevocationProbe },
  onAfterClick?: () => Promise<void>,
  retry?: { page: string; leave: () => void; arrive: () => void },
): Promise<RevocationOutcome> {
  // Prima il comando nella pagina, come farebbe un utente; se manca o non funziona, quello della prima pagina del
  // percorso; poi la pagina dedicata; infine l'API.
  const notes: string[] = [];
  const same = (a: string, b: string) => a.replace(/[#?].*$/, '').replace(/\/$/, '') === b.replace(/[#?].*$/, '').replace(/\/$/, '');
  for (const other of [null, ...(retry && !same(retry.page, page.url()) ? [retry.page] : [])]) {
    if (other) {
      retry!.leave();
      await page.goto(other, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
      await page.waitForLoadState('load', { timeout: 10000 }).catch(() => {});
      await page.waitForTimeout(1500);
      retry!.arrive();
    }
    const found = await findRevokeInPage(page);
    const link = found?.frame.locator('[data-scookie-revoke]').first();
    if (found && link) {
      const label = await describeElement(link);
      await link.scrollIntoViewIfNeeded({ timeout: 3000 }).catch(() => {});
      const uiBefore = new Set(await consentUiSnapshot(page));
      const urlBefore = page.url();
      await link.click({ timeout: 5000 }).catch(() => link.click({ timeout: 5000, force: true }).catch(() => {}));
      await page.waitForTimeout(1000);
      // l'interfaccia può comparire con qualche ritardo (il pannello viene spesso caricato al clic)
      let uiAfter = await consentUiSnapshot(page);
      if (!uiAfter.some((n) => !uiBefore.has(n))) {
        await page.waitForTimeout(2500);
        uiAfter = await consentUiSnapshot(page);
      }
      // la sonda descrive il primo tentativo (la pagina in cui si trovava l'utente): è quella che dice se il comando funziona lì
      if (!probe.value) probe.value = {
        command: label,
        urlBefore,
        urlAfter: page.url(),
        uiOpened: uiAfter.filter((n) => !uiBefore.has(n)).slice(0, 8),
        cmpVisible: await bannerVisible(page, await detectCmps(page), banner).catch(() => false),
      };
      await onAfterClick?.().catch(() => {});
      const r = await performChoice(page, 'rifiuta', banner, waitAfterMs, bannerWaitMs, undefined, false);
      if (r.outcome === 'eseguito') {
        const how = `click su ${label}, poi rifiuto ${r.clicked?.length ? `con ${r.clicked.join(', poi ')}` : `(${r.detail})`}`;
        return other
          ? { outcome: 'eseguita', via: 'link', otherPage: other, how: `${notes.length ? notes.join('; ') : 'nessun comando nella pagina'}; tornati alla prima pagina del percorso (${other}): ${how}` }
          : { outcome: 'eseguita', via: 'link', how };
      }
      notes.push(`${other ? `sulla prima pagina del percorso (${other}) ` : ''}click su ${label}, ma rifiuto non eseguito (${r.detail})`);
    } else if (other) notes.push(`nessun comando nemmeno sulla prima pagina del percorso (${other})`);
  }
  if (revokePage) {
    retry?.leave();
    await page.goto(revokePage, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
    await page.waitForTimeout(1500);
    retry?.arrive();
    // nella pagina di gestione dei cookie di solito c'è il pulsante che riapre il banner
    let reopened = false;
    for (const f of frames(page)) {
      if (!(await findRevokeControl(f))) continue;
      const link = f.locator('[data-scookie-revoke]').first();
      await link.click({ timeout: 5000 }).catch(() => link.click({ timeout: 5000, force: true }).catch(() => {}));
      await page.waitForTimeout(1000);
      reopened = true;
      break;
    }
    const where = `${notes.length ? `${notes.join('; ')}; ` : 'nessun comando nella pagina; '}aperta la pagina di gestione dei cookie trovata nella sitemap (${revokePage})`;
    const r = await performChoice(page, 'rifiuta', banner, waitAfterMs, reopened ? bannerWaitMs : 1500, undefined, false);
    if (r.outcome === 'eseguito') return { outcome: 'eseguita', via: 'pagina', how: `${where}, poi rifiuto ${r.clicked?.length ? `con ${r.clicked.join(', poi ')}` : `(${r.detail})`}` };
    // Pagina di preferenze propria del sito (interruttori e "Salva"), non il banner del gestore: si disattivano le
    // categorie modificabili e si salva, come farebbe un utente; poi si legge cosa registra il gestore del consenso.
    const form = await rejectOnPreferencesPage(page).catch(() => null);
    if (form?.ok) {
      await page.waitForTimeout(waitAfterMs);
      const checks: string[] = [];
      for (const a of await detectCmps(page)) {
        const c = a.checkConsent(await a.consentState(page).catch(() => null), 'rifiuta');
        checks.push(
          c.consistent === true
            ? `${a.name} registra il rifiuto`
            : c.consistent === false
              ? `${a.name} registra ancora il consenso (${c.detail}): la pagina non risulta collegata al gestore del consenso`
              : `stato di ${a.name} non leggibile (${c.detail})`,
        );
      }
      return {
        outcome: 'eseguita',
        via: 'pagina',
        how: `${where}: la pagina ha un proprio modulo di preferenze, non il banner del gestore; ${form.steps.join(', poi ')}${checks.length ? `. Dopo il salvataggio: ${checks.join('; ')}` : ''}`,
      };
    }
    notes.push(`pagina ${revokePage} aperta, ma rifiuto non eseguito (${r.detail}${form ? `; modulo di preferenze: ${form.detail}` : ''})`);
  }
  // Banner riaperto con l'API del CMP (come fa il suo link "Impostazioni cookie"), poi rifiuto con un click vero
  for (const a of await detectCmps(page)) {
    if (!a.reopen || !(await a.reopen(page).catch(() => false))) continue;
    await page.waitForTimeout(1500);
    const r = await performChoice(page, 'rifiuta', banner, waitAfterMs, bannerWaitMs, undefined, false);
    if (r.outcome === 'eseguito') {
      return {
        outcome: 'eseguita',
        via: 'api',
        how: `${notes.length ? `${notes.join('; ')}; ` : ''}banner riaperto con l'API di ${a.name} (la stessa del suo link "Impostazioni cookie"), poi rifiuto ${r.clicked?.length ? `con ${r.clicked.join(', poi ')}` : `(${r.detail})`}`,
      };
    }
    notes.push(`banner riaperto con l'API di ${a.name}, ma rifiuto non eseguito (${r.detail})`);
  }
  for (const a of await detectCmps(page)) {
    const r = await a.choose(page, 'rifiuta', 'api').catch(() => null);
    if (r?.ok) {
      await page.waitForTimeout(waitAfterMs);
      return { outcome: 'eseguita', via: 'api', how: `${notes.length ? notes.join('; ') : 'nessun link per riaprire le preferenze trovato nella pagina'}; revoca simulata ${r.detail.replace(/^scelta eseguita /, '')}, che un utente non può fare` };
    }
  }
  return { outcome: 'non-trovata', via: null, how: `${notes.length ? notes.join('; ') : 'nessun link per riaprire le preferenze trovato nella pagina'} e nessuna API del CMP utilizzabile` };
}

/** Pulsanti X noti dei gestori (solo quelli che sono davvero una X, non "Continua senza accettare"). */
const KNOWN_CLOSE = ['#hs-eu-close-button', '#hs-banner-close-button', '#onetrust-close-btn-container button', '.cky-banner-btn-close', '.cmplz-close', '#didomi-notice-x-button', '.iubenda-cs-close-btn'];

/**
 * Scenario "chiudi": si chiude il banner con la X, come fa chi vuole solo toglierlo di mezzo. Si registra cosa
 * resta nello stato del consenso (rifiuto, consenso o nessuna scelta). Il comportamento dopo la chiusura si confronta
 * poi con quello dopo il rifiuto e dopo l'accettazione.
 */
export async function performClose(
  page: Page,
  banner: BannerConfig | undefined,
  waitAfterMs: number,
  bannerWaitMs: number,
  onStart?: () => void,
): Promise<InteractionReport> {
  const { adapters, visible, states: before } = await observeBanner(page, banner, bannerWaitMs);
  const base: InteractionReport = {
    method: 'nessuno',
    detectedCmps: adapters.map((a) => a.name),
    outcome: visible ? 'non-trovato' : 'non-applicabile',
    layer: null,
    via: null,
    detail: visible ? 'nessuna X di chiusura nel banner' : 'nessun banner visibile',
    verification: 'non-applicabile',
    verificationDetail: '',
    consentStateBefore: before,
    bannerVisibleBefore: visible,
    bannerVisibleAfter: null,
  };
  if (!visible) return base;
  let label: string | null = null;
  let method = '';
  // prima le X note dei gestori, poi quelle riconosciute dal testo o dall'etichetta (×, "Chiudi", "Dismiss cookie banner")
  for (const sel of KNOWN_CLOSE) {
    for (const f of frames(page)) {
      const el = f.locator(sel).first();
      if (!(await el.isVisible().catch(() => false))) continue;
      const desc = await describeElement(el);
      const quoted = /"([^"]+)"/.exec(desc)?.[1]?.trim() ?? '';
      if (quoted && TEXTS.reject.test(quoted)) continue;
      onStart?.();
      await el.click({ timeout: 5000 }).catch(() => el.click({ timeout: 5000, force: true }).catch(() => {}));
      label = desc;
      method = 'adattatore';
      break;
    }
    if (label) break;
  }
  if (!label) {
    const c = (await scan(page)).candidates.find((x) => TEXTS.close.test(x.text) && !TEXTS.reject.test(x.text));
    if (!c) return base;
    onStart?.();
    label = await clickCandidate(c);
    method = 'euristica';
  }
  await page.waitForTimeout(waitAfterMs);
  const after = await readStates(page, adapters);
  const stillVisible = await bannerVisible(page, adapters, banner).catch(() => false);
  // Cosa ha registrato il gestore: si legge con le stesse verifiche del rifiuto e dell'accettazione
  let effect: NonNullable<InteractionReport['closeEffect']> = 'non-verificabile';
  const notes: string[] = [];
  for (const a of adapters.filter((x) => x.id !== 'tcf' || adapters.length === 1)) {
    const asReject = a.checkConsent(after[a.id], 'rifiuta');
    const asAccept = a.checkConsent(after[a.id], 'accetta');
    if (asAccept.consistent === true) effect = 'consenso';
    else if (asReject.consistent === true && effect !== 'consenso') effect = 'rifiuto';
    else if (asReject.consistent === null && asAccept.consistent === null && effect === 'non-verificabile') effect = 'nessuna-scelta';
    notes.push(`${a.name}: ${asReject.detail}`);
  }
  const effectText: Record<string, string> = {
    rifiuto: 'il gestore registra un rifiuto',
    consenso: 'il gestore registra un consenso',
    'nessuna-scelta': 'il gestore non registra alcuna scelta',
    'non-verificabile': 'stato del consenso non leggibile',
  };
  return {
    ...base,
    method: method === 'adattatore' ? 'chiusura-x' : 'euristica',
    outcome: 'eseguito',
    layer: 'chiusura-x',
    via: 'click',
    clicked: [label],
    detail: `click su ${label}`,
    verification: effect === 'non-verificabile' ? 'non-verificabile' : 'verificato',
    verificationDetail: `${effectText[effect]}${notes.length ? ` (${notes.join('; ')})` : ''}; dopo il click: ${bannerOutcome(stillVisible)}`,
    closeEffect: effect,
    consentStateAfter: after,
    bannerVisibleAfter: stillVisible,
  };
}
