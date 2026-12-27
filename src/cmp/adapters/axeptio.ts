import { COOKIE_MAP_EXPR, selectorAdapter } from './base.js';

/**
 * Axeptio: il widget è in uno shadow DOM sotto #axeptio_overlay, i testi sono scelti dal sito ("No, grazie", "Scelgo io").
 * La scelta è nel cookie axeptio_cookies: un valore per fornitore, più i campi di servizio con prefisso "$$".
 */
export const axeptio = selectorAdapter({
  id: 'axeptio',
  name: 'Axeptio',
  detectExpr: `window.axeptioSDK || window.axeptioSettings`,
  detectSelectors: ['#axeptio_overlay'],
  bannerSelectors: ['#axeptio_overlay #axeptio_btn_acceptAll', '#axeptio_overlay #axeptio_btn_dismiss'],
  reject: { firstLayer: ['#axeptio_overlay #axeptio_btn_dismiss'] },
  accept: { firstLayer: ['#axeptio_overlay #axeptio_btn_acceptAll'] },
  stateExpr: `(() => { const m = ${COOKIE_MAP_EXPR}; if (!m.axeptio_cookies) return null; try { const v = JSON.parse(m.axeptio_cookies); return { completata: v['$$completed'] ?? null, consentMode: v['$$googleConsentMode'] ?? null, fornitori: Object.fromEntries(Object.entries(v).filter(([k]) => !k.startsWith('$$'))) }; } catch { return null; } })()`,
  check(state, choice) {
    const s = state as { completata: boolean | null; consentMode: Record<string, unknown> | null; fornitori: Record<string, boolean> } | null;
    if (!s?.completata) return { consistent: null, detail: 'cookie axeptio_cookies assente o scelta non completata' };
    const on = Object.keys(s.fornitori).filter((k) => s.fornitori[k]);
    const off = Object.keys(s.fornitori).filter((k) => !s.fornitori[k]);
    const detail = `fornitori accettati: ${on.join(', ') || 'nessuno'}; rifiutati: ${off.join(', ') || 'nessuno'}`;
    if (choice === 'accetta') return { consistent: !off.length, detail };
    // i fornitori dichiarati necessari restano attivi e il cookie non li distingue: decide se ce n'è di rifiutati
    const ads = s.consentMode?.ad_storage === 'granted' || s.consentMode?.analytics_storage === 'granted';
    return { consistent: ads ? false : off.length ? true : null, detail };
  },
});
