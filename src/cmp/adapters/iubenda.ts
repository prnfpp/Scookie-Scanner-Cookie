import { consentFromFlags, selectorAdapter, COOKIE_MAP_EXPR } from './base.js';

export const iubenda = selectorAdapter({
  id: 'iubenda',
  name: 'iubenda',
  detectExpr: `window._iub && window._iub.cs`,
  detectSelectors: ['#iubenda-cs-banner'],
  // il banner nuovo è fatto di componenti (tb-banner-wrapper) con shadow DOM annidati, senza #iubenda-cs-banner
  bannerSelectors: ['#iubenda-cs-banner', 'tb-banner-wrapper .tb-banner-wrapper'],
  reject: {
    firstLayer: ['#iubenda-cs-banner .iubenda-cs-reject-btn', 'tb-banner-wrapper .reject-button'],
    close: ['#iubenda-cs-banner .iubenda-cs-close-btn'],
    openPreferences: ['#iubenda-cs-banner .iubenda-cs-customize-btn'],
    preferencesReject: ['#iubenda-iframe .iub-btn-reject', '#iubenda-iframe #iubFooterBtn'],
  },
  accept: { firstLayer: ['#iubenda-cs-banner .iubenda-cs-accept-btn', 'tb-banner-wrapper .accept-button'] },
  // "Premi ancora per continuare 1/2": con il testo lungo il primo clic lo scorre soltanto (ilpost.it)
  pressAgain: /premi ancora|press again|\b1\/2\b/i,
  // Finalità del pannello delle preferenze: caselle #purpose-1…5 (la prima, "Necessari", è bloccata)
  categoriesExpr: `(() => {
    const boxes = Array.from(document.querySelectorAll('#iubenda-iframe input[id^="purpose-"]')).filter((i) => ((i.labels && i.labels[0]) || i).getBoundingClientRect().width > 0);
    return boxes.length ? boxes.map((i) => ({ label: (((i.labels && i.labels[0]) || i).innerText || i.id).trim().split('\\n')[0], checked: i.checked, disabled: i.disabled })) : null;
  })()`,
  // iubenda salva il consenso nel cookie _iub_cs-<id> (JSON con le finalità).
  stateExpr: `(() => { const m = ${COOKIE_MAP_EXPR}; const k = Object.keys(m).find((n) => n.startsWith('_iub_cs-')); let v = null; try { v = k ? JSON.parse(m[k]) : null; } catch { v = m[k]; } return { cookie: k || null, valore: v }; })()`,
  check(state, choice) {
    const v = (state as { valore?: { purposes?: Record<string, boolean>; consent?: boolean } } | null)?.valore;
    if (!v) return { consistent: null, detail: 'cookie di consenso iubenda non trovato' };
    if (v.purposes) {
      // Finalità iubenda: 1 necessari, 2 funzionalità, 3 esperienza, 4 misurazione, 5 marketing
      return consentFromFlags(v.purposes, ['3', '4', '5'], choice);
    }
    if (typeof v.consent === 'boolean') {
      const ok = choice === 'rifiuta' ? v.consent === false : v.consent === true;
      return { consistent: ok, detail: `consent=${v.consent}` };
    }
    return { consistent: null, detail: 'formato del consenso iubenda non riconosciuto' };
  },
});
