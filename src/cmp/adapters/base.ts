import type { Page } from 'playwright';
import type { DeclaredItem } from '../../types.js';
import { clickFirst, describeElement, findVisible, waitFor, type ClickedElement, type OnGesture } from '../dom.js';
import { anyShown } from '../visibility.js';
import { categoriesOn, turnOffCategories } from '../categories.js';
import { PAYWALL_TEXT, TEXTS } from '../heuristic.js';
import type { CmpAdapter, Choice, ChoiceResult, ConsentCheck } from '../types.js';

/**
 * Descrizione dichiarativa di un CMP basato su selettori.
 * Le espressioni JavaScript sono stringhe valutate nella pagina.
 */
export interface SelectorCmpSpec {
  id: string;
  name: string;
  /** Espressione JS che vale true se il CMP è caricato. */
  detectExpr: string;
  /** Selettori che identificano il CMP nel DOM. */
  detectSelectors: string[];
  /** Selettori di un banner visibile (primo livello). */
  bannerSelectors: string[];
  /**
   * Espressione JS che dice se il banner è mostrato secondo lo stato del gestore (true/false), o null se non lo
   * si può leggere. Se vale true si controlla comunque che un elemento di `bannerSelectors` sia sullo schermo.
   */
  bannerStateExpr?: string;
  /** Testo del banner quando il primo clic sul comando non ha ancora effetto e va ripetuto. */
  pressAgain?: RegExp;
  reject: {
    firstLayer: string[];
    /** Pulsante X / "continua senza accettare". */
    close?: string[];
    openPreferences?: string[];
    preferencesReject?: string[];
    /** Espressione JS di ripiego che rifiuta tramite API. */
    api?: string;
  };
  accept: {
    firstLayer: string[];
    api?: string;
  };
  /**
   * Espressione JS che restituisce le categorie del secondo livello lette dagli interruttori del gestore,
   * come [{ label, checked, disabled }] (solo quelle visibili, con il pannello delle preferenze aperto).
   */
  categoriesExpr?: string;
  /** Espressione JS che restituisce lo stato del consenso (serializzabile). */
  stateExpr: string;
  check(state: unknown, choice: Choice): ConsentCheck;
  declared?(page: Page): Promise<DeclaredItem[] | null>;
  /** Espressione JS che riapre il banner (per la revoca). */
  reopenExpr?: string;
}

async function evalExpr<T>(page: Page, expr: string): Promise<T | null> {
  try {
    return (await page.evaluate(expr)) as T;
  } catch {
    return null;
  }
}

export function selectorAdapter(spec: SelectorCmpSpec): CmpAdapter {
  const bannerVisible = (page: Page) => anyShown(page, spec.bannerSelectors);

  const clicked = (layer: ChoiceResult['layer'], ...els: ClickedElement[]): ChoiceResult => ({
    ok: true,
    layer,
    via: 'click',
    detail: els.map((e) => `click su ${e.label} (${e.selector})`).join(', poi '),
    clicked: els.map((e) => e.label),
  });

  return {
    id: spec.id,
    name: spec.name,
    async detect(page) {
      if (await evalExpr<boolean>(page, `(() => { try { return !!(${spec.detectExpr}); } catch { return false; } })()`)) return true;
      // Basta la presenza nel DOM: il banner può essere nascosto se il consenso è già stato dato.
      return (await page.locator(spec.detectSelectors.join(', ')).count().catch(() => 0)) > 0;
    },
    bannerVisible,
    ...(spec.bannerStateExpr
      ? {
          async isBannerVisible(page: Page) {
            const st = await evalExpr<boolean | null>(page, `(() => { try { return ${spec.bannerStateExpr}; } catch { return null; } })()`);
            if (st === null || st === undefined) return null;
            return st ? bannerVisible(page) : false;
          },
        }
      : {}),
    ...(spec.reopenExpr
      ? {
          async reopen(page: Page) {
            return (await evalExpr(page, `(() => { ${spec.reopenExpr}; return true; })()`)) !== null;
          },
        }
      : {}),
    async choose(page, choice, mode, gesture?: OnGesture) {
      if (mode === 'api') {
        const api = choice === 'accetta' ? spec.accept.api : spec.reject.api;
        if (!api) return null;
        await gesture?.('scelta');
        return (await evalExpr(page, `(() => { ${api}; return true; })()`)) !== null
          ? { ok: true, layer: null, via: 'api', detail: `scelta eseguita via API del CMP: ${api}` }
          : { ok: false, layer: null, via: null, detail: `chiamata API non riuscita: ${api}` };
      }
      const again = async (el: ClickedElement): Promise<ClickedElement[]> => {
        if (!spec.pressAgain) return [];
        await page.waitForTimeout(800);
        const banner = await findVisible(page, spec.bannerSelectors[0]);
        if (!banner || !spec.pressAgain.test(await banner.innerText().catch(() => ''))) return [];
        const second = await clickFirst(page, [el.selector], 'scelta', gesture);
        return second ? [{ ...second, label: `${second.label} (secondo clic, richiesto dal banner)` }] : [];
      };
      if (choice === 'accetta') {
        const sel = await clickFirst(page, spec.accept.firstLayer, 'scelta', gesture);
        if (sel) return clicked('primo-livello', sel, ...(await again(sel)));
        return { ok: false, layer: null, via: null, detail: 'pulsante "Accetta" non trovato' };
      }
      // "Rifiuta e abbonati": il comando di rifiuto del gestore porta a un acquisto. Non si clicca: non è un rifiuto gratuito
      let wall = '';
      const free = async (selectors: string[]): Promise<string[]> => {
        const out: string[] = [];
        for (const s of selectors) {
          const el = await findVisible(page, s);
          const label = el ? await describeElement(el) : '';
          if (PAYWALL_TEXT.test(label)) wall ||= label;
          else out.push(s);
        }
        return out;
      };
      /** Rifiuto dentro le preferenze. Un comando che salva, e non rifiuta, vale solo con le categorie spente. */
      const rejectInPreferences = async (): Promise<ClickedElement[] | null> => {
        for (const s of await free(spec.reject.preferencesReject ?? [])) {
          const el = await findVisible(page, s);
          if (!el) continue;
          const text = /"([^"]+)"/.exec(await describeElement(el))?.[1]?.trim() ?? '';
          const rejects = TEXTS.reject.test(text) || /refuse|reject|deny|decline|s-rall|necessary/i.test(s);
          const off = rejects ? [] : await turnOffCategories(page, gesture);
          const done = await clickFirst(page, [s], 'scelta', gesture);
          if (done) return [...off.map((label) => ({ selector: 'interruttore', label })), done];
        }
        return null;
      };
      const first = await clickFirst(page, await free(spec.reject.firstLayer), 'scelta', gesture);
      if (first) return clicked('primo-livello', first, ...(await again(first)));
      // Pannello riaperto dopo aver accettato, con le categorie accese: la X lo chiuderebbe lasciando il consenso
      if (spec.reject.preferencesReject && (await categoriesOn(page))) {
        const inPanel = await rejectInPreferences();
        if (inPanel) return clicked('secondo-livello', ...inPanel);
      }
      const close = spec.reject.close && (await clickFirst(page, await free(spec.reject.close), 'scelta', gesture));
      // Un pulsante di chiusura con un testo di rifiuto (es. OneTrust "Continua senza accettare") è un rifiuto al primo livello.
      if (close) return clicked(TEXTS.reject.test(/"([^"]+)"/.exec(close.label)?.[1]?.trim() ?? '') ? 'primo-livello' : 'chiusura-x', close);
      // Pannello delle preferenze già aperto (es. riaperto dal link nel footer per revocare): si rifiuta lì
      if (spec.reject.preferencesReject) {
        const direct = await rejectInPreferences();
        if (direct) return clicked('secondo-livello', ...direct);
      }
      if (spec.reject.openPreferences && spec.reject.preferencesReject) {
        const open = await clickFirst(page, spec.reject.openPreferences, 'apertura', gesture);
        if (open) {
          let inner: ClickedElement[] | null = null;
          await waitFor(async () => !!(inner = await rejectInPreferences()), 5000, 400);
          if (inner) return clicked('secondo-livello', open, ...(inner as ClickedElement[]));
        }
      }
      if (wall) return { ok: false, layer: null, via: null, detail: `il rifiuto porta a un'offerta a pagamento (${wall}): nessun rifiuto gratuito applicato` };
      return { ok: false, layer: null, via: null, detail: 'pulsante "Rifiuta" non trovato né al primo né al secondo livello' };
    },
    async consentState(page) {
      return evalExpr(page, `(() => { try { return ${spec.stateExpr}; } catch (e) { return { errore: String(e) }; } })()`);
    },
    checkConsent: spec.check,
    ...(spec.reject.close ? { closeSelectors: spec.reject.close } : {}),
    ...(spec.categoriesExpr
      ? {
          async categories(page: Page) {
            const v = await evalExpr<{ label: string; checked: boolean; disabled: boolean }[]>(page, `(() => { try { return ${spec.categoriesExpr}; } catch { return null; } })()`);
            return Array.isArray(v) ? v : null;
          },
        }
      : {}),
    declared: spec.declared,
  };
}

/** Utility per le verifiche: categorie attive in un elenco con ID noti. */
export function consentFromFlags(
  flags: Record<string, unknown> | null | undefined,
  nonEssentialKeys: string[],
  choice: Choice,
): ConsentCheck {
  if (!flags || typeof flags !== 'object') return { consistent: null, detail: 'stato del consenso non leggibile' };
  const on = nonEssentialKeys.filter((k) => flags[k] === true);
  if (choice === 'rifiuta') {
    return on.length
      ? { consistent: false, detail: `dopo il rifiuto risultano attive: ${on.join(', ')}` }
      : { consistent: true, detail: `nessuna categoria non necessaria attiva (${nonEssentialKeys.join(', ')})` };
  }
  return on.length
    ? { consistent: true, detail: `categorie attive: ${on.join(', ')}` }
    : { consistent: false, detail: 'dopo l\'accettazione nessuna categoria non necessaria risulta attiva' };
}

/** Espressione JS che restituisce i cookie leggibili da document.cookie come oggetto nome → valore. */
export const COOKIE_MAP_EXPR = `Object.fromEntries(document.cookie.split('; ').filter(Boolean).map((c) => { const i = c.indexOf('='); return [c.slice(0, i), decodeURIComponent(c.slice(i + 1))]; }))`;
