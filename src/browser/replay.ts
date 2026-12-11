import type { Frame, Locator, Page } from 'playwright';
import { readableFrame } from '../cmp/dom.js';
import { maskPii, typedValuesFromUrl, undeclaredPersonal } from '../util/pii.js';
import { registrableDomain } from '../util/domains.js';
import type { Collector } from './collector.js';

/** Un'azione dell'operatore durante la navigazione manuale, registrata per poterla rigiocare. */
export interface RecordedStep {
  /** "indietro": l'operatore è tornato alla pagina precedente (es. dopo una pagina di errore). */
  type: 'click' | 'fill' | 'select' | 'check' | 'indietro';
  /** Selettore CSS dell'elemento, il più stabile trovato (id, name, data-testid, aria-label, percorso). */
  css: string;
  /** Testo visibile dell'elemento: serve se il selettore non funziona più. */
  text: string;
  tag: string;
  value?: string;
  /**
   * Campo riservato (password, codice monouso, carta di pagamento): il valore non si registra mai. Un percorso con un
   * passo riservato non si può rigiocare in automatico.
   */
  secret?: boolean;
  checked?: boolean;
  /** Pagina in cui è avvenuta l'azione. */
  url: string;
}

export interface RecordedPath {
  site: string;
  start: string;
  savedAt: string;
  fromSession: string;
  steps: RecordedStep[];
}

export interface ReplayOutcome {
  pages: string[];
  stepsDone: number;
  stepsTotal: number;
  /** Motivo dell'interruzione, se il percorso non è stato completato. */
  stoppedAt?: string;
  seconds: number;
  /** Valori inseriti nei campi durante il percorso (i dati di prova registrati), per riconoscerli nelle richieste. */
  fills?: { value: string; hint: string }[];
  /** Pagina in cui il percorso si è fermato e inizio del suo testo visibile: dice se il sito ha mostrato un'altra schermata. */
  stopPage?: { url: string; text: string };
}

/** Valori dei campi di un percorso registrato, con il nome o l'etichetta del campo: sono i dati di prova da riconoscere. */
export function recordedFills(steps: RecordedStep[], siteUrl?: string): { value: string; hint: string }[] {
  const byField = new Map<string, { value: string; hint: string }>();
  for (const st of steps) if (st.type === 'fill' && !st.secret && st.value?.trim()) byField.set(st.css, { value: st.value, hint: `${st.css} ${st.text}` });
  // dati inseriti dall'operatore ritrovati negli indirizzi delle pagine del sito su cui ha agito
  if (siteUrl) {
    const domain = registrableDomain(new URL(siteUrl).hostname);
    for (const st of steps) for (const v of typedValuesFromUrl(st.url, (h) => registrableDomain(h) === domain)) byField.set(v.field, { value: v.value, hint: v.hint });
  }
  return [...byField.values()];
}

/**
 * Valori del percorso che sembrano dati personali e non sono tra i dati di prova dichiarati (tipo e campo, mai il valore):
 * il percorso non si salva e non si rigioca. I dati di prova vanno digitati come dichiarati in `datiDiProva`.
 */
export function undeclaredFills(steps: RecordedStep[], siteUrl?: string): string[] {
  const out = new Set<string>();
  for (const f of recordedFills(steps, siteUrl)) {
    const tipo = undeclaredPersonal(f.value, f.hint);
    if (tipo) out.add(`${tipo} (campo ${f.hint.replace(/\s+/g, ' ').trim().slice(0, 60)})`);
  }
  return [...out];
}

/** Il percorso contiene un campo riservato (password e simili): il valore non è registrato e non si può rigiocare. */
export const hasSecretStep = (steps: RecordedStep[]) => steps.some((st) => st.secret || (st.type === 'fill' && /type=["']?password/i.test(st.css)));

/**
 * Registratore iniettato nelle pagine della navigazione manuale. Ignora il riquadro di Scookie e i banner dei
 * gestori del consenso (la scelta sul banner la fa il tool). Le azioni arrivano a __scookieRec.
 */
export const RECORDER = `(() => {
  if (window.__scookieRecOn) return;
  window.__scookieRecOn = true;
  const CONSENT = '#scookie-operatore, #onetrust-banner-sdk, #onetrust-pc-sdk, #onetrust-consent-sdk, #hs-eu-cookie-confirmation, #hs-banner-parent, #hs-modal, #CybotCookiebotDialog, #didomi-host, #usercentrics-root, #iubenda-cs-banner, #cc-main, #cmplz-cookiebanner-container, .cky-consent-container, .cky-preference-center';
  const ACTIONABLE = 'a, button, input, select, textarea, label, summary, [role="button"], [role="option"], [role="radio"], [role="checkbox"], [role="tab"], [role="link"], [onclick]';
  const esc = (v) => (window.CSS && CSS.escape ? CSS.escape(v) : v.replace(/[^\\w-]/g, '\\\\$&'));
  const stable = (v) => v && !/\\d{4,}|[a-f0-9]{8,}|^(ember|react|mui|radix|headlessui|ng-)/i.test(v);
  const unique = (sel) => { try { return document.querySelectorAll(sel).length === 1; } catch (e) { return false; } };
  const selector = (el) => {
    if (el.id && stable(el.id) && unique('#' + esc(el.id))) return '#' + esc(el.id);
    for (const a of ['data-testid', 'data-test', 'data-cy', 'data-qa', 'name', 'aria-label', 'placeholder', 'title']) {
      const v = el.getAttribute(a);
      if (v && v.length < 80) {
        const s = el.tagName.toLowerCase() + '[' + a + '="' + v.replace(/"/g, '\\\\"') + '"]';
        if (unique(s)) return s;
      }
    }
    if (el.tagName === 'INPUT' && (el.type === 'radio' || el.type === 'checkbox') && el.name) {
      const s = 'input[name="' + el.name + '"][value="' + (el.value || '').replace(/"/g, '\\\\"') + '"]';
      if (unique(s)) return s;
    }
    const parts = [];
    for (let n = el; n && n.nodeType === 1 && n !== document.body && parts.length < 6; n = n.parentElement) {
      let p = n.tagName.toLowerCase();
      if (n.id && stable(n.id)) { parts.unshift('#' + esc(n.id)); break; }
      const sib = n.parentElement ? Array.from(n.parentElement.children).filter((c) => c.tagName === n.tagName) : [];
      if (sib.length > 1) p += ':nth-of-type(' + (sib.indexOf(n) + 1) + ')';
      parts.unshift(p);
    }
    return parts.join(' > ');
  };
  const send = (type, el, extra) => {
    if (!el || el.closest(CONSENT)) return;
    try {
      window.__scookieRec && window.__scookieRec(Object.assign({ type, css: selector(el), text: (type === 'click' ? (el.innerText || el.value || el.getAttribute('aria-label') || '') : ((el.labels && el.labels[0] && el.labels[0].innerText) || el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.getAttribute('name') || '')).trim().replace(/\\s+/g, ' ').slice(0, 80), tag: el.tagName.toLowerCase(), url: location.href }, extra || {}));
    } catch (e) {}
  };
  // ritorno alla pagina precedente con il pulsante del browser: si registra per rigiocarlo
  try {
    const nav = performance.getEntriesByType('navigation')[0];
    if (nav && nav.type === 'back_forward') {
      const sendBack = () => { try { window.__scookieRec && window.__scookieRec({ type: 'indietro', css: '', text: '', tag: '', url: location.href }); } catch (e) {} };
      if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', sendBack); else sendBack();
    }
  } catch (e) {}
  window.addEventListener('popstate', () => {
    try { window.__scookieRec && window.__scookieRec({ type: 'indietro', css: '', text: '', tag: '', url: location.href }); } catch (e) {}
  });
  document.addEventListener('click', (e) => {
    const t = e.target instanceof Element ? e.target.closest(ACTIONABLE) || e.target : null;
    if (!t || !e.isTrusted) return;
    // i campi si registrano col loro valore (evento change), non col click
    if (t.matches('input:not([type=checkbox]):not([type=radio]):not([type=submit]):not([type=button]), textarea, select')) return;
    if (t.matches('input[type=checkbox], input[type=radio]')) return;
    send('click', t);
  }, true);
  // Campi in cui l'operatore ha digitato: alcuni moduli (campi con maschera, componenti propri) non emettono un
  // evento "change" dell'utente; il valore si registra allora all'uscita dal campo, all'invio del modulo o all'uscita
  // dalla pagina.
  const dirty = new Set();
  const TEXT_FIELD = 'input:not([type=checkbox]):not([type=radio]):not([type=submit]):not([type=button]):not([type=file]), textarea';
  const sendFill = (t) => {
    dirty.delete(t);
    {
      // campi riservati: si registra che il campo è stato compilato, mai il valore
      const ac = (t.getAttribute('autocomplete') || '').toLowerCase();
      const hint = ((t.getAttribute('name') || '') + ' ' + (t.id || '')).toLowerCase();
      const secret = t.type === 'password' || /password|one-time-code|cc-(number|csc|exp)/.test(ac) || /passw|pwd|\\botp\\b|cvv|cvc|card.?number|numero.?carta/.test(hint);
      send('fill', t, secret ? { value: '', secret: true } : { value: t.value });
    }
  };
  const flush = () => { for (const t of Array.from(dirty)) { if (t.isConnected) sendFill(t); else dirty.delete(t); } };
  document.addEventListener('input', (e) => {
    const t = e.target;
    if (e.isTrusted && t instanceof Element && t.matches(TEXT_FIELD) && !t.closest(CONSENT)) dirty.add(t);
  }, true);
  // Campi con maschera (es. Inputmask sulle date): la libreria blocca il tasto e scrive il valore da sé, con eventi
  // "input" e "change" non generati dall'utente, che qui sopra si scartano. Il tasto premuto e l'incolla invece sono
  // dell'utente: bastano a segnare il campo come compilato, il valore si legge poi all'uscita dal campo.
  const markTyped = (e) => {
    const t = e.target;
    if (e.isTrusted && t instanceof Element && t.matches(TEXT_FIELD) && !t.closest(CONSENT)) dirty.add(t);
  };
  document.addEventListener('keydown', markTyped, true);
  document.addEventListener('paste', markTyped, true);
  document.addEventListener('focusout', (e) => {
    const t = e.target;
    // dopo l'eventuale "change" del browser, che ha già registrato il valore
    if (t instanceof Element && dirty.has(t)) setTimeout(() => { if (dirty.has(t)) sendFill(t); }, 0);
  }, true);
  document.addEventListener('submit', flush, true);
  window.addEventListener('pagehide', flush, true);
  document.addEventListener('change', (e) => {
    const t = e.target;
    if (!(t instanceof Element) || !e.isTrusted) return;
    if (t.matches('select')) send('select', t, { value: t.value });
    else if (t.matches('input[type=checkbox], input[type=radio]')) send('check', t, { checked: t.checked });
    else if (t.matches('input, textarea')) sendFill(t);
  }, true);
})()`;

/**
 * Primo elemento visibile tra quelli che corrispondono: `first()` prende il primo nel codice della pagina, che può essere
 * una copia nascosta (versione per dispositivi mobili, scheda non attiva) mentre quello che l'operatore ha usato è visibile.
 */
async function firstVisible(loc: Locator): Promise<Locator | null> {
  const n = Math.min(await loc.count().catch(() => 0), 20);
  for (let i = 0; i < n; i++) {
    const el = loc.nth(i);
    if (await el.isVisible().catch(() => false)) return el;
  }
  return null;
}

/** Cerca l'elemento di un passo: prima il selettore, poi il testo visibile. */
async function locate(page: Page, step: RecordedStep, timeout: number): Promise<Locator | null> {
  const frames: (Page | Frame)[] = [page, ...page.frames().filter((f) => f !== page.mainFrame() && readableFrame(f))];
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    for (const f of frames) {
      const byCss = await firstVisible(f.locator(step.css));
      if (byCss) return byCss;
      if (step.type === 'click' && step.text) {
        // stesso testo su più elementi (es. "Procedi" nella scheda auto e in quella moto, o nella versione per
        // dispositivi mobili nascosta): conta quello visibile, non il primo nel codice della pagina
        const byText = (await firstVisible(f.getByText(step.text, { exact: true }))) ?? (await firstVisible(f.getByRole('button', { name: step.text, exact: true })));
        if (byText) return byText;
      }
      // campi: il selettore registrato può essere cambiato (id generati, struttura diversa); si ripiega su etichetta,
      // segnaposto o nome registrati, come li cercherebbe una persona
      if (step.type !== 'click' && step.text) {
        for (const alt of [f.getByLabel(step.text, { exact: true }), f.getByPlaceholder(step.text, { exact: true }), f.locator(`${step.tag || '*'}[name="${step.text.replace(/"/g, '\\"')}"]`)]) {
          const el = await firstVisible(alt);
          if (el) return el;
        }
      }
    }
    await page.waitForTimeout(500);
  }
  // ultimo tentativo: elemento presente ma non visibile (es. casella nascosta dietro un'etichetta grafica)
  const hidden = page.locator(step.css).first();
  return (await hidden.count().catch(() => 0)) ? hidden : null;
}

/** Il campo contiene il valore scritto, a meno di separatori e segnaposto della maschera (es. "01/01/1980" e "01/01/1980"). */
export const sameTyped = (got: string, want: string) => {
  const norm = (v: string) => v.replace(/[^\p{L}\p{N}]/gu, '').toLowerCase();
  return norm(got) === norm(want);
};

/**
 * Perché l'elemento non c'è, per chi deve rifare la registrazione: presente ma nascosto (il passo precedente non ha
 * prodotto l'effetto atteso, es. un campo non validato) oppure assente dalla pagina (pagina o modulo diversi).
 */
async function notFoundHint(page: Page, step: RecordedStep): Promise<string> {
  const byCss = await page.locator(step.css).count().catch(() => 0);
  const byText = step.type === 'click' && step.text ? await page.getByText(step.text, { exact: true }).count().catch(() => 0) : 0;
  // il passo era su un altro sito o su un'altra pagina: il percorso non è andato avanti (es. un campo non accettato)
  const hostOfUrl = (u: string) => {
    try {
      return new URL(u).hostname;
    } catch {
      return '';
    }
  };
  const wrongSite = step.url && hostOfUrl(step.url) && hostOfUrl(step.url) !== hostOfUrl(page.url());
  const where = wrongSite ? `; durante la registrazione il passo era su ${hostOfUrl(step.url)}, ora la pagina è ancora su ${hostOfUrl(page.url())}: il passo precedente non ha portato avanti (un campo non accettato, un avviso del sito o un passo non registrato)` : '';
  if (byCss || byText) return ` (presente nella pagina ma non visibile: ${byCss} con il selettore registrato, ${byText} con il testo${where})`;
  return ` (assente dalla pagina ${maskPii(page.url()).slice(0, 120)}${where})`;
}

const describe = (s: RecordedStep, i: number) => `passo ${i + 1} (${s.type} su ${s.text ? `"${s.text}"` : s.css})`;

/**
 * Rigioca un percorso registrato dall'operatore, dopo la scelta sul banner: stessi clic e stessi valori nei campi
 * (i dati di prova). Così il flusso con i moduli diventa una sessione automatica, ripetibile in ogni esecuzione.
 */
export async function replayJourney(page: Page, collector: Collector, path: RecordedPath): Promise<ReplayOutcome & { lastPage: Page }> {
  const started = Date.now();
  const pages: string[] = [maskPii(page.url())];
  const context = page.context();
  // Le pagine aperte in una nuova scheda (come durante la registrazione) diventano la pagina su cui proseguire
  let cur = page;
  const watched = new Set<Page>();
  const watch = (p: Page) => {
    if (watched.has(p)) return;
    watched.add(p);
    p.on('framenavigated', (frame: Frame) => {
      if (frame !== p.mainFrame()) return;
      const url = maskPii(frame.url());
      if (url === 'about:blank') return;
      collector.currentUrl = url;
      if (pages[pages.length - 1] !== url) pages.push(url);
    });
  };
  watch(page);
  const onPage = (p: Page) => {
    watch(p);
    cur = p;
    // la scheda può aver già caricato la pagina prima di essere osservata
    void p
      .waitForLoadState('domcontentloaded')
      .then(() => {
        const url = maskPii(p.url());
        if (url && url !== 'about:blank' && pages[pages.length - 1] !== url) {
          collector.currentUrl = url;
          pages.push(url);
        }
      })
      .catch(() => {});
  };
  context.on('page', onPage);
  let done = 0;
  let stoppedAt: string | undefined;
  let lastFilled: Locator | null = null;
  let retyped = 0;
  let stopPage: ReplayOutcome['stopPage'];
  try {
    for (const [i, step] of path.steps.entries()) {
      if (cur.isClosed()) cur = context.pages().filter((p) => !p.isClosed()).pop() ?? cur;
      await cur.waitForLoadState('domcontentloaded', { timeout: 15000 }).catch(() => {});
      if (step.type === 'indietro') {
        await cur.goBack({ timeout: 15000, waitUntil: 'load' }).catch(() => null);
        done++;
        await cur.waitForTimeout(700);
        continue;
      }
      if (step.secret) {
        stoppedAt = `${describe(step, i)}: campo riservato (password o simile), il valore non è registrato`;
        break;
      }
      let el = await locate(cur, step, 15000);
      // Campo appena compilato con un valore inserito tutto insieme: alcuni moduli (suggerimenti, verifiche sul valore,
      // maschere) reagiscono solo ai tasti. Si riscrive il valore un carattere alla volta e si cerca di nuovo.
      const prev = path.steps[i - 1];
      // (anche quando l'elemento c'è ma resta nascosto, come un elenco di suggerimenti che non si è aperto)
      if ((!el || !(await el.isVisible().catch(() => false))) && prev?.type === 'fill' && prev.value && lastFilled) {
        await lastFilled.fill('', { timeout: 5000 }).catch(() => {});
        await lastFilled.pressSequentially(prev.value, { delay: 60, timeout: 15000 }).catch(() => {});
        await lastFilled.blur().catch(() => {});
        await cur.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
        const again = await locate(cur, step, 10000);
        if (again && (await again.isVisible().catch(() => false))) retyped++;
        el = again ?? el;
      }
      if (!el) {
        stoppedAt = `${describe(step, i)}: elemento non trovato${await notFoundHint(cur, step)}`;
        break;
      }
      try {
        if (step.type === 'click') await el.click({ timeout: 10000 }).catch(() => el.click({ timeout: 5000, force: true }));
        else if (step.type === 'fill') {
          const want = step.value ?? '';
          await el.fill(want, { timeout: 10000 });
          // Campo con maschera o con verifica sui tasti: il valore inserito tutto insieme può essere rifiutato o
          // riformattato male. Se il campo non contiene ciò che si è scritto, lo si riscrive un tasto alla volta.
          if (want && !sameTyped(await el.inputValue({ timeout: 5000 }).catch(() => ''), want)) {
            await el.fill('', { timeout: 5000 }).catch(() => {});
            await el.click({ timeout: 5000 }).catch(() => {});
            await el.pressSequentially(want, { delay: 60, timeout: 15000 }).catch(() => {});
            retyped++;
          }
          lastFilled = el;
        }
        else if (step.type === 'select') await el.selectOption(step.value ?? '', { timeout: 10000 });
        else await el.setChecked(!!step.checked, { timeout: 10000, force: true });
      } catch (e) {
        stoppedAt = `${describe(step, i)}: ${(e as Error).message.split('\n')[0]}`;
        break;
      }
      done++;
      await cur.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
      await cur.waitForTimeout(700);
      await collector.snapshot(cur).catch(() => {});
    }
    // l'ultima pagina del percorso resta aperta qualche secondo, come farebbe una persona
    await cur.waitForTimeout(3000).catch(() => {});
    if (stoppedAt) {
      // cosa mostrava il sito quando il percorso si è fermato (es. "targa non trovata", un'altra schermata del modulo)
      const text = await cur
        .evaluate(() => (document.body?.innerText ?? '').replace(/\s+/g, ' ').trim().slice(0, 600))
        .catch(() => '');
      stopPage = { url: maskPii(cur.url()), text: maskPii(text) };
      if (retyped) stoppedAt += ` (dopo ${retyped === 1 ? 'una riscrittura' : `${retyped} riscritture`} del campo precedente un carattere alla volta)`;
    }
    await collector.snapshot(cur).catch(() => {});
  } finally {
    context.off('page', onPage);
  }
  const fills = recordedFills(path.steps, path.site);
  return { pages, stepsDone: done, stepsTotal: path.steps.length, ...(fills.length ? { fills } : {}), ...(stoppedAt ? { stoppedAt } : {}), ...(stopPage ? { stopPage } : {}), seconds: Math.round((Date.now() - started) / 1000), lastPage: cur };
}
