import type { Locator, Page } from 'playwright';
import { normalizeDeclaredCategory } from '../classify/classifier.js';
import { readToggles } from './analysis.js';
import { showOneTrustCategory } from './categories.js';
import { clickFirst, describeElement, findVisible, waitFor, type ClickedElement, type OnGesture } from './dom.js';
import { TEXTS, clickCandidate, consentFrames, isPreferences, scan } from './heuristic.js';
import type { ChoiceResult, ConsentCheck } from './types.js';

/**
 * Scenario "personalizza": accettare solo la categoria statistica e verificare che parta solo quella.
 * Implementato solo per i CMP in cui la scelta per categoria si può eseguire e verificare in modo affidabile.
 */
export interface Personalizer {
  /**
   * Esegue la scelta: modalità click (come un utente) o API (ripiego, dichiarato nel report). Come negli adattatori,
   * `gesture` si attende subito prima di ogni click o chiamata: la scelta inizia dal primo interruttore cambiato.
   */
  choose(page: Page, mode: 'click' | 'api', gesture?: OnGesture): Promise<ChoiceResult | null>;
  /** Verifica sullo stato registrato dal CMP: solo statistica attiva. */
  check(page: Page): Promise<ConsentCheck>;
}

// "Analisi" è il nome italiano della categoria statistica in HubSpot
const STATS_RE = /statist|analytic|analitic|\banalisi\b|prestazion|performance|misurazion|measurement/i;

/** Imposta una casella o un interruttore, anche quando l'input è nascosto dietro un elemento grafico. */
async function setToggle(page: Page, input: Locator, on: boolean, gesture: OnGesture | undefined, name?: string): Promise<string | null> {
  if ((await input.count()) === 0) return null;
  const el = input.first();
  const checked = await el.isChecked().catch(() => null);
  if (checked === on) return null;
  const label = name ? `"${name}"` : await describeElement(el);
  // L'attesa di un input nascosto dietro un elemento grafico si fa prima di segnare la scelta, non dopo
  const shown = !gesture || (await el.waitFor({ state: 'visible', timeout: 3000 }).then(() => true, () => false));
  await gesture?.('scelta');
  try {
    await el.setChecked(on, { force: true, timeout: shown ? 3000 : 250 });
  } catch {
    const id = await el.getAttribute('id');
    const forLabel = id ? page.locator(`label[for="${id}"]`).first() : null;
    if (forLabel && (await forLabel.count())) await forLabel.click({ force: true, timeout: 3000 }).catch(() => {});
    else await el.click({ force: true, timeout: 3000 }).catch(() => {});
  }
  // il clic forzato non aspetta un pannello che sta ancora scorrendo in vista e può cadere a vuoto: si controlla e si ripete
  if ((await el.isChecked().catch(() => on)) !== on) {
    const id = await el.getAttribute('id').catch(() => null);
    const target = id && (await page.locator(`label[for="${id}"]`).count()) ? page.locator(`label[for="${id}"]`).first() : el;
    await target.click({ timeout: 2000 }).catch(() => {});
    if ((await el.isChecked().catch(() => on)) !== on) await el.evaluate((n) => (n as HTMLElement).click()).catch(() => {});
  }
  return `${on ? 'attivazione' : 'disattivazione'} di ${label}`;
}

const result = (via: 'click' | 'api', detail: string, clicked: string[]): ChoiceResult => ({ ok: true, layer: 'secondo-livello', via, detail, clicked });

/* ---------------- OneTrust ---------------- */

interface OtGroupInfo {
  id: string;
  name: string;
  always: boolean;
  size: number;
}

async function otGroups(page: Page): Promise<OtGroupInfo[]> {
  return page
    .evaluate(`(() => {
      const d = window.OneTrust && OneTrust.GetDomainData ? OneTrust.GetDomainData() : null;
      const out = [];
      const walk = (g) => {
        out.push({ id: String(g.OptanonGroupId || ''), name: g.GroupName || '', always: /always/i.test(String(g.Status || '')), size: (g.Cookies || []).length + (g.FirstPartyCookies || []).length + (g.Hosts || []).length });
        (g.SubGroups || []).forEach(walk);
      };
      ((d && d.Groups) || []).forEach(walk);
      return out;
    })()`)
    .then((x) => x as OtGroupInfo[])
    .catch(() => []);
}

const statsGroup = (groups: OtGroupInfo[]) =>
  groups.find((g) => !g.always && g.size > 0 && STATS_RE.test(g.name) && normalizeDeclaredCategory(g.name) === 'statistica');

const onetrust: Personalizer = {
  async choose(page, mode, gesture) {
    const groups = await otGroups(page);
    const stats = statsGroup(groups);
    if (!stats) return { ok: false, layer: null, via: null, detail: 'nessuna categoria statistica separata e rifiutabile nella configurazione OneTrust' };
    const others = groups.filter((g) => !g.always && g.size > 0 && g.id !== stats.id);
    if (mode === 'api') {
      await gesture?.('scelta');
      const ok = await page
        .evaluate(`(() => { OneTrust.RejectAll(); OneTrust.UpdateConsent('Category', '${stats.id}:1'); return true; })()`)
        .catch(() => false);
      return ok ? result('api', `OneTrust.RejectAll() e UpdateConsent('Category', '${stats.id}:1')`, []) : null;
    }
    const open = await clickFirst(page, ['#onetrust-pc-btn-handler', '.ot-sdk-show-settings'], 'apertura', gesture);
    if (!open) return { ok: false, layer: null, via: null, detail: 'pulsante delle preferenze OneTrust non trovato' };
    const steps: string[] = [open.label];
    await waitFor(async () => !!(await findVisible(page, '#onetrust-pc-sdk')), 5000, 300);
    await showOneTrustCategory(page, stats.id);
    const s = await setToggle(page, page.locator(`#onetrust-pc-sdk input#ot-group-id-${stats.id}`), true, gesture, stats.name);
    if (s) steps.push(s);
    // sottogruppo senza un interruttore proprio (si sceglie solo il gruppo che lo contiene): non si salva una scelta diversa
    const statsOn = await page.locator(`#onetrust-pc-sdk input#ot-group-id-${stats.id}`).first().isChecked({ timeout: 1000 }).catch(() => false);
    if (!statsOn) return { ok: false, layer: null, via: null, detail: `la categoria "${stats.name}" non ha un interruttore proprio nel centro preferenze` };
    for (const g of others) {
      const input = page.locator(`#onetrust-pc-sdk input#ot-group-id-${g.id}`);
      if (await input.first().isChecked({ timeout: 500 }).catch(() => false)) await showOneTrustCategory(page, g.id);
      const o = await setToggle(page, input, false, gesture, g.name);
      if (o) steps.push(o);
    }
    const save = await clickFirst(page, ['#onetrust-pc-sdk .save-preference-btn-handler'], 'scelta', gesture);
    if (!save) return { ok: false, layer: null, via: null, detail: 'pulsante "Conferma le mie scelte" OneTrust non trovato' };
    steps.push(save.label);
    return result('click', `categoria "${stats.name}" (${stats.id}) attivata, le altre lasciate disattive`, steps);
  },
  async check(page) {
    const groups = await otGroups(page);
    const stats = statsGroup(groups);
    const active = String((await page.evaluate('window.OnetrustActiveGroups || window.OptanonActiveGroups || ""').catch(() => '')) ?? '')
      .split(',')
      .filter(Boolean);
    if (!stats) return { consistent: null, detail: 'categoria statistica non identificata' };
    const others = groups.filter((g) => !g.always && g.size > 0 && g.id !== stats.id && active.includes(g.id));
    if (!active.includes(stats.id)) return { consistent: false, detail: `la categoria "${stats.name}" non risulta attiva (attivi: ${active.join(', ')})` };
    return others.length
      ? { consistent: false, detail: `risultano attive anche: ${others.map((g) => `"${g.name}"`).join(', ')}` }
      : { consistent: true, detail: `attiva solo "${stats.name}" tra le categorie rifiutabili (attivi: ${active.join(', ')})` };
  },
};

/* ---------------- Cookiebot ---------------- */

const CB = {
  stats: '#CybotCookiebotDialogBodyLevelButtonStatistics, #CybotCookiebotDialogBodyLevelButtonStatisticsInline',
  prefs: '#CybotCookiebotDialogBodyLevelButtonPreferences, #CybotCookiebotDialogBodyLevelButtonPreferencesInline',
  mkt: '#CybotCookiebotDialogBodyLevelButtonMarketing, #CybotCookiebotDialogBodyLevelButtonMarketingInline',
};

const cookiebot: Personalizer = {
  async choose(page, mode, gesture) {
    if (mode === 'api') {
      await gesture?.('scelta');
      const ok = await page.evaluate('(window.Cookiebot || window.CookieConsent).submitCustomConsent(false, true, false), true').catch(() => false);
      return ok ? result('api', 'Cookiebot.submitCustomConsent(preferenze: no, statistica: sì, marketing: no)', []) : null;
    }
    const steps: string[] = [];
    // Le caselle possono essere al primo livello o nella scheda "Dettagli/Personalizza".
    if (!(await findVisible(page, CB.stats))) {
      const open = await clickFirst(page, ['#CybotCookiebotDialogBodyLevelButtonCustomize', '#CybotCookiebotDialogNavDetails'], 'apertura', gesture);
      if (open) steps.push(open.label);
      await waitFor(async () => !!(await findVisible(page, CB.stats)), 4000, 300);
    }
    const stat = await setToggle(page, page.locator(CB.stats).filter({ visible: true }), true, gesture);
    if (stat === null && !(await page.locator(CB.stats).count())) return { ok: false, layer: null, via: null, detail: 'casella "Statistiche" di Cookiebot non trovata' };
    if (stat) steps.push(stat);
    for (const sel of [CB.prefs, CB.mkt]) {
      const o = await setToggle(page, page.locator(sel).filter({ visible: true }), false, gesture);
      if (o) steps.push(o);
    }
    const save = await clickFirst(page, ['#CybotCookiebotDialogBodyLevelButtonLevelOptinAllowallSelection', '#CybotCookiebotDialogBodyButtonAcceptSelected'], 'scelta', gesture);
    if (!save) return { ok: false, layer: null, via: null, detail: 'pulsante "Consenti la selezione" di Cookiebot non trovato' };
    steps.push(save.label);
    return result('click', 'solo la categoria statistica selezionata', steps);
  },
  async check(page) {
    const c = (await page
      .evaluate('(() => { const c = (window.Cookiebot || window.CookieConsent || {}).consent; return c ? { p: c.preferences, s: c.statistics, m: c.marketing } : null; })()')
      .catch(() => null)) as { p: boolean; s: boolean; m: boolean } | null;
    if (!c) return { consistent: null, detail: 'Cookiebot.consent non leggibile' };
    if (!c.s) return { consistent: false, detail: 'la categoria statistica non risulta accettata' };
    return c.p || c.m
      ? { consistent: false, detail: `risultano accettate anche: ${[c.p && 'preferenze', c.m && 'marketing'].filter(Boolean).join(', ')}` }
      : { consistent: true, detail: 'accettata solo la categoria statistica' };
  },
};

/* ---------------- vanilla-cookieconsent ---------------- */

const vanilla: Personalizer = {
  async choose(page, mode, gesture) {
    if (mode === 'api') return null;
    const steps: string[] = [];
    const open: ClickedElement | null = await clickFirst(page, [
      '#cc_div #cm [data-cc="c-settings"]',
      '#cc_div #cm #c-s-bn:text-matches("impostaz|preferenz|personalizz|gestisci|settings|customi", "i")',
      '#cc-main .cm [data-role="show"]',
    ], 'apertura', gesture);
    if (!open) return { ok: false, layer: null, via: null, detail: 'pulsante delle preferenze non trovato' };
    steps.push(open.label);
    const toggles = page.locator('#s-cnt input.c-tgl, #cc-main .pm input.section__toggle');
    await waitFor(async () => (await toggles.count()) > 0, 4000, 300);
    const n = await toggles.count();
    let statsFound = false;
    for (let i = 0; i < n; i++) {
      const t = toggles.nth(i);
      if (await t.isDisabled().catch(() => false)) continue;
      const value = (await t.getAttribute('value')) ?? '';
      const block = await t.evaluate((el) => (el.closest('.c-bl, .pm__section') as HTMLElement | null)?.innerText ?? '').catch(() => '');
      const isStats = STATS_RE.test(value) || STATS_RE.test(block.split('\n')[0] ?? '');
      statsFound ||= isStats;
      const s = await setToggle(page, t, isStats, gesture);
      if (s) steps.push(s);
    }
    if (!statsFound) return { ok: false, layer: null, via: null, detail: 'nessuna categoria statistica tra le preferenze' };
    const save = await clickFirst(page, ['#s-cnt #s-sv-bn', '#cc-main .pm [data-role="save"]'], 'scelta', gesture);
    if (!save) return { ok: false, layer: null, via: null, detail: 'pulsante di salvataggio delle preferenze non trovato' };
    steps.push(save.label);
    return result('click', 'solo la categoria statistica selezionata', steps);
  },
  async check(page) {
    const v = (await page
      .evaluate("(() => { const m = document.cookie.match(/(?:^|; )cc_cookie=([^;]*)/); if (!m) return null; try { const x = JSON.parse(decodeURIComponent(m[1])); return x.categories || x.level || null; } catch { return null; } })()")
      .catch(() => null)) as string[] | null;
    if (!v) return { consistent: null, detail: 'cookie cc_cookie non leggibile' };
    const others = v.filter((c) => !/necessar|tecnic|essen[tz]ial|strict|required/i.test(c) && !STATS_RE.test(c));
    if (!v.some((c) => STATS_RE.test(c))) return { consistent: false, detail: `categoria statistica non accettata (accettate: ${v.join(', ')})` };
    return others.length ? { consistent: false, detail: `accettate anche: ${others.join(', ')}` } : { consistent: true, detail: `categorie accettate: ${v.join(', ')}` };
  },
};

/* ---------------- iubenda ---------------- */

/** Finalità di iubenda: 1 necessari, 2 funzionalità, 3 esperienza, 4 misurazione, 5 marketing. */
const iubendaPersonalizer: Personalizer = {
  async choose(page, mode, gesture) {
    if (mode === 'api') return null;
    const open = await clickFirst(page, ['#iubenda-cs-banner .iubenda-cs-customize-btn', '#iubenda-cs-banner .iubenda-cs-preferences-link', 'tb-banner-wrapper .tb-banner-tab-button.inactive'], 'apertura', gesture);
    if (!open) return { ok: false, layer: null, via: null, detail: 'pulsante delle preferenze di iubenda non trovato' };
    const steps = [open.label];
    await waitFor(async () => !!(await findVisible(page, '#iubFooterBtn')), 5000, 300);
    const box = (n: number) => page.locator(`#iubenda-iframe input#purpose-${n}`);
    if (!(await box(4).count())) return { ok: false, layer: null, via: null, detail: 'nessuna categoria statistica separata e rifiutabile (Misurazione) nel pannello di iubenda' };
    const name = async (n: number) => (await box(n).evaluate((i) => ((i as HTMLInputElement).labels?.[0]?.innerText ?? '').trim()).catch(() => '')) || `finalità ${n}`;
    for (const n of [4, 2, 3, 5]) {
      const step = await setToggle(page, box(n), n === 4, gesture, await name(n));
      if (step) steps.push(step);
    }
    const save = await clickFirst(page, ['#iubFooterBtn'], 'scelta', gesture);
    if (!save) return { ok: false, layer: null, via: null, detail: 'pulsante "Salva e continua" di iubenda non trovato' };
    return result('click', 'solo la finalità "Misurazione" attivata', [...steps, save.label]);
  },
  async check(page) {
    const p = (await page
      .evaluate("(() => { const m = document.cookie.match(/(?:^|; )_iub_cs-[^=]*=([^;]*)/); try { return JSON.parse(decodeURIComponent(m[1])).purposes || null; } catch { return null; } })()")
      .catch(() => null)) as Record<string, boolean> | null;
    if (!p) return { consistent: null, detail: 'finalità non leggibili nel cookie di iubenda' };
    const state = `finalità registrate: ${Object.entries(p).map(([k, v]) => `${k}=${v ? 'sì' : 'no'}`).join(', ')}`;
    return { consistent: !!p['4'] && !p['3'] && !p['5'], detail: `iubenda, ${state} (4 = misurazione, 5 = marketing)` };
  },
};

/* ---------------- Complianz ---------------- */

/** Categorie di Complianz: il valore di data-category è anche il nome del cookie che registra la scelta. */
const CMPLZ = { stats: 'cmplz_statistics', others: ['cmplz_marketing', 'cmplz_preferences'] };
/** Nome della categoria come lo vede l'utente (titolo della categoria nel banner). */
async function cmplzName(box: Locator, fallback: string): Promise<string> {
  const t = await box
    .first()
    .evaluate((i) => (i.closest('.cmplz-category')?.querySelector('.cmplz-category-title')?.textContent ?? '').trim())
    .catch(() => '');
  return t || fallback;
}

const cmplzInput = (cat: string) => `.cmplz-cookiebanner input[type="checkbox"][data-category="${cat}"]`;

/**
 * Casella di una categoria: quella visibile, oppure (se l'input è nascosto dietro l'interruttore grafico) quella del
 * banner mostrato. Complianz può avere più banner nella pagina (optin/optout), uno solo con la classe cmplz-show.
 */
async function cmplzBox(page: Page, cat: string): Promise<Locator> {
  const visible = page.locator(cmplzInput(cat)).filter({ visible: true });
  return (await visible.count()) ? visible : page.locator(`.cmplz-cookiebanner.cmplz-show input[type="checkbox"][data-category="${cat}"]`);
}

const complianz: Personalizer = {
  async choose(page, mode, gesture) {
    if (mode === 'api') return null;
    const steps: string[] = [];
    const open = await clickFirst(page, ['.cmplz-cookiebanner .cmplz-view-preferences'], 'apertura', gesture);
    if (!open) return { ok: false, layer: null, via: null, detail: 'pulsante "Visualizza le preferenze" di Complianz non trovato' };
    steps.push(open.label);
    await waitFor(async () => (await (await cmplzBox(page, CMPLZ.stats)).count()) > 0, 4000, 300);
    const stats = await cmplzBox(page, CMPLZ.stats);
    if (!(await stats.count())) return { ok: false, layer: null, via: null, detail: 'nessuna categoria statistica (cmplz_statistics) tra le preferenze di Complianz' };
    const on = await setToggle(page, stats, true, gesture, await cmplzName(stats, 'Statistiche'));
    if (on) steps.push(on);
    for (const cat of CMPLZ.others) {
      const box = await cmplzBox(page, cat);
      const off = await setToggle(page, box, false, gesture, await cmplzName(box, cat));
      if (off) steps.push(off);
    }
    const save = await clickFirst(page, ['.cmplz-cookiebanner .cmplz-save-preferences'], 'scelta', gesture);
    if (!save) return { ok: false, layer: null, via: null, detail: 'pulsante "Salva preferenze" di Complianz non trovato' };
    steps.push(save.label);
    return result('click', 'solo la categoria statistica selezionata (Statistiche attiva; Marketing e Preferenze disattive)', steps);
  },
  async check(page) {
    const m = (await page.evaluate(`(() => { const o = {}; for (const c of document.cookie.split('; ')) { const i = c.indexOf('='); const k = c.slice(0, i); if (k.startsWith('cmplz_')) o[k] = decodeURIComponent(c.slice(i + 1)); } return o; })()`).catch(() => null)) as Record<string, string> | null;
    if (!m || !Object.keys(m).length) return { consistent: null, detail: 'cookie cmplz_* non trovati' };
    const show = (k: string) => `${k}=${m[k] ?? '(assente)'}`;
    const state = [CMPLZ.stats, ...CMPLZ.others].map(show).join(', ');
    if (m[CMPLZ.stats] !== 'allow') return { consistent: false, detail: `Complianz: la categoria statistica non risulta accettata (${state})` };
    // una categoria non configurata nel banner può mancare: vale come non accettata
    const extra = CMPLZ.others.filter((k) => m[k] === 'allow');
    return extra.length
      ? { consistent: false, detail: `Complianz: risultano accettate anche ${extra.join(', ')} (${state})` }
      : { consistent: true, detail: `Complianz: accettata solo la statistica (${state})` };
  },
};

/** Personalizzatori per id di adattatore. */
/* ---------------- Avacy ---------------- */

/**
 * "Solo statistica" (linee guida del Garante): attivi i soli strumenti analitici che raccolgono dati aggregati su
 * traffico e uso del sito; bloccati profilazione e marketing. Nel centro preferenze di Avacy vuol dire:
 * - Google Consent Mode: attivo solo analytics_storage;
 * - finalità TCF: attive 1 (archiviazione sul dispositivo, necessaria ai cookie analitici), 8 (misurare le prestazioni
 *   dei contenuti) e 9 (statistiche sul pubblico); spente le altre, compresa la 7 (misura degli annunci, marketing);
 * - terze parti: attive solo quelle di statistica (Google Analytics, Matomo); spente le altre, compresa Microsoft
 *   Clarity, che registra le singole sessioni e non dati aggregati.
 */
export const AVACY_STATS = {
  gcm: ['analytics_storage'],
  purposes: ['1', '8', '9'],
  vendorName: /google analytics|matomo|piwik/i,
};
const AVACY_CPC = '.as-oil #as-oil-cpc';

export function checkAvacyStats(s: { purposes?: Record<string, boolean> | null; gcm?: string[] | null } | null): ConsentCheck {
  if (!s || !s.purposes || !s.gcm) return { consistent: null, detail: 'stato di Avacy non leggibile' };
  const purposes = Object.entries(s.purposes).filter(([, v]) => v === true).map(([k]) => k);
  const state = `Consent Mode: ${s.gcm.join(', ') || 'nessuno'}; finalità TCF: ${purposes.join(', ') || 'nessuna'}`;
  if (!s.gcm.includes('analytics_storage')) return { consistent: false, detail: `Avacy: statistica non accettata (${state})` };
  const extraGcm = s.gcm.filter((g) => !AVACY_STATS.gcm.includes(g));
  const extraPurposes = purposes.filter((p) => !AVACY_STATS.purposes.includes(p));
  if (extraGcm.length || extraPurposes.length) {
    return { consistent: false, detail: `Avacy: accettato anche ${[...extraGcm, ...extraPurposes.map((p) => `finalità ${p}`)].join(', ')} (${state})` };
  }
  return { consistent: true, detail: `Avacy: accettata solo la statistica (${state})` };
}

const avacyPersonalizer: Personalizer = {
  async choose(page, mode, gesture) {
    if (mode === 'api') return null;
    const steps: string[] = [];
    const open = await clickFirst(page, ['.as-oil #as-oil-first-layer .as-js-advanced-settings'], 'apertura', gesture);
    if (!open) return { ok: false, layer: null, via: null, detail: 'pulsante "Maggiori informazioni" di Avacy non trovato' };
    steps.push(open.label);
    if (!(await waitFor(async () => (await page.locator(`${AVACY_CPC} input[type=checkbox]`).count()) > 0, 5000, 300))) {
      return { ok: false, layer: null, via: null, detail: 'centro preferenze di Avacy non aperto' };
    }
    // Gli interruttori stanno in schede diverse (Finalità, Finalità IAB, Terze parti…): si cambiano con un click
    // sull'input, che fa scattare gli stessi eventi dell'interruttore grafico anche nelle schede non visibili.
    await gesture?.('scelta');
    const changed = (await page
      .locator(`${AVACY_CPC} input[type=checkbox]`)
      .evaluateAll(
        (inputs, want) => {
          const out: string[] = [];
          const vendorRe = new RegExp(want.vendorSrc, 'i');
          for (const el of inputs as HTMLInputElement[]) {
            if (el.disabled) continue;
            const id = el.id;
            let on: boolean | null = null;
            let m: RegExpMatchArray | null;
            if ((m = id.match(/gcmPurpose-slider-(.+)$/))) on = want.gcm.includes(m[1]);
            else if ((m = id.match(/^as-js-purpose-slider-(\d+)$/))) on = want.purposes.includes(m[1]);
            else if (/vendor-slider-/.test(id)) {
              let n: HTMLElement | null = el;
              while (n && (n.innerText || '').trim().length < 4) n = n.parentElement;
              on = vendorRe.test((n?.innerText || '').split('\n')[0]);
            }
            if (on === null || el.checked === on) continue;
            el.click();
            let n: HTMLElement | null = el;
            while (n && (n.innerText || '').trim().length < 4) n = n.parentElement;
            out.push(`${on ? 'attivazione' : 'disattivazione'} di "${(n?.innerText || id).trim().split('\n')[0].slice(0, 60)}"`);
          }
          return out;
        },
        { gcm: AVACY_STATS.gcm, purposes: AVACY_STATS.purposes, vendorSrc: AVACY_STATS.vendorName.source },
      )
      .catch(() => null)) as string[] | null;
    if (!changed) return { ok: false, layer: null, via: null, detail: 'interruttori del centro preferenze di Avacy non leggibili' };
    steps.push(...changed);
    const save = await clickFirst(page, [`${AVACY_CPC} .as-js-optin`], 'scelta', gesture);
    if (!save) return { ok: false, layer: null, via: null, detail: 'pulsante "Salva" di Avacy non trovato' };
    steps.push(save.label);
    return result('click', 'solo statistica: Google Analytics (Consent Mode analytics_storage, finalità TCF 1, 8, 9, terze parti di statistica); pubblicità, profilazione e altre terze parti disattivate', steps);
  },
  async check(page) {
    const s = (await page
      .evaluate(`(async () => { const st = await window.AVACY.status(); return { purposes: await window.AVACY.getPurposeConsents(), gcm: st && st.gcm }; })()`)
      .catch(() => null)) as Parameters<typeof checkAvacyStats>[0];
    return checkAvacyStats(s);
  },
};

export const PERSONALIZERS: Record<string, Personalizer> = {
  onetrust,
  cookiebot,
  complianz,
  iubenda: iubendaPersonalizer,
  'vanilla-cookieconsent': vanilla,
  avacy: avacyPersonalizer,
};

/* ---------------- Generico (banner sconosciuti, HubSpot) ---------------- */

/**
 * Scelta per categoria tramite l'interfaccia, per i banner senza un personalizzatore dedicato: si aprono le preferenze,
 * si attiva solo la categoria statistica, si disattivano le altre modificabili e si salva. Dichiarato come euristica.
 */
export const genericPersonalizer: Personalizer = {
  async choose(page, mode, gesture) {
    if (mode === 'api') return null;
    const steps: string[] = [];
    const prefs = (await scan(page)).candidates.find(isPreferences);
    // senza un comando per le preferenze, le categorie possono essere già nel primo livello (es. Klaro): lo dicono gli interruttori
    if (prefs) steps.push(await clickCandidate(prefs, 'apertura', gesture));
    let found: { frame: import('playwright').Frame; t: { label: string; checked: boolean; disabled: boolean; index?: number } }[] = [];
    await waitFor(
      async () => {
        found = [];
        for (const { frame: f, scoped } of await consentFrames(page, (await scan(page)).candidates)) for (const t of await readToggles(f, scoped).catch(() => [])) found.push({ frame: f, t });
        return found.some((x) => x.t.index !== undefined && !x.t.disabled);
      },
      5000,
      400,
    );
    const editable = found.filter((x) => x.t.index !== undefined && !x.t.disabled);
    if (!prefs && !editable.length) return { ok: false, layer: null, via: null, detail: 'pulsante delle preferenze non trovato nel banner' };
    if (!editable.some((x) => STATS_RE.test(x.t.label))) return { ok: false, layer: null, via: null, detail: `nessuna categoria statistica tra le preferenze (${editable.map((x) => x.t.label).join(', ') || 'nessun interruttore'})` };
    for (const { frame, t } of editable) {
      const want = STATS_RE.test(t.label);
      if (t.checked === want) continue;
      const el = frame.locator(`[data-scookie-t="${t.index}"]`).first();
      await gesture?.('scelta');
      await el.click({ force: true, timeout: 3000 }).catch(() => el.evaluate((n) => (n as HTMLElement).click()));
      steps.push(`${want ? 'attivazione' : 'disattivazione'} di "${t.label}"`);
    }
    const save = (await scan(page)).candidates.find((c) => TEXTS.preferencesSave.test(c.text));
    if (!save) return { ok: false, layer: null, via: null, detail: 'pulsante per salvare le preferenze non trovato' };
    steps.push(await clickCandidate(save, 'scelta', gesture));
    return result('click', 'solo la categoria statistica selezionata (euristica sull\'interfaccia)', steps);
  },
  async check(page) {
    // HubSpot registra le categorie nel cookie __hs_cookie_cat_pref (1 statistica, 2 pubblicità, 3 funzionalità)
    const pref = (await page.evaluate("(document.cookie.match(/(?:^|; )__hs_cookie_cat_pref=([^;]*)/) || [])[1] || null").catch(() => null)) as string | null;
    if (pref) {
      const v = Object.fromEntries(decodeURIComponent(pref).split(/[_,]/).map((x) => x.split(':')));
      if (v['1'] !== 'true') return { consistent: false, detail: `HubSpot: categoria statistica non accettata (${pref})` };
      return v['2'] === 'true' ? { consistent: false, detail: `HubSpot: accettata anche la pubblicità (${pref})` } : { consistent: true, detail: `HubSpot: ${pref}` };
    }
    return { consistent: null, detail: 'stato del consenso non leggibile: la scelta si verifica sul traffico osservato' };
  },
};
