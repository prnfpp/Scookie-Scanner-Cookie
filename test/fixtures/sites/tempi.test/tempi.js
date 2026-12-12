/*
 * Sito di prova per il momento della scelta e della revoca. Le pagine scelgono il comportamento con gli attributi del
 * tag script:
 * - data-ricarica: dopo l'apertura delle preferenze (e prima di qualsiasi scelta) la pagina scrive o rinnova i cookie;
 * - data-viola: il clic su "Rifiuta tutti" scrive subito cookie e storage di tracciamento e invia dati.
 * La scrittura avviene 300 ms dopo l'apertura e cade per forza prima del clic di rifiuto: nel banner il pulsante compare
 * dopo 1,5 s; nella revoca lo strumento, dopo il comando "Impostazioni cookie", attende almeno 1 s prima di cercarlo.
 */
(() => {
  const opt = document.currentScript.dataset;
  const set = (n, v) => { document.cookie = `${n}=${v}; path=/; max-age=3600`; };
  const get = (n) => (document.cookie.match(new RegExp(`(?:^|; )${n}=([^;]*)`)) || [])[1];
  const hit = (ev) => { new Image().src = `http://www.google-analytics.com:{{PORT}}/g/collect?v=2&tid=G-PROVA&en=${ev}`; };
  const uid = () => `GS1.1.${Date.now()}.${Math.random().toString(36).slice(2)}`;
  const $ = (id) => document.getElementById(id);
  const banner = document.createElement('div');
  banner.setAttribute('role', 'dialog');
  banner.setAttribute('aria-label', 'Cookie');
  banner.style.cssText = 'display:none;position:fixed;left:0;right:0;bottom:0;background:#fff;border:1px solid #000;padding:20px';
  banner.innerHTML = '<p>Questo sito usa i cookie.</p><button id="acc">Accetta tutti</button> <button id="pref">Gestisci preferenze</button> <button id="rej" style="display:none">Rifiuta tutti</button>';
  document.body.append(banner);
  const close = () => { banner.style.display = 'none'; };
  const openPrefs = (attesaRifiuto) => {
    banner.style.display = 'block';
    $('acc').style.display = 'none';
    $('pref').style.display = 'none';
    if (opt.ricarica !== undefined) setTimeout(() => { set('_ga_PROVA', uid()); localStorage.setItem('_hjid', uid()); hit('apertura'); }, 300);
    setTimeout(() => { $('rej').style.display = ''; }, attesaRifiuto);
  };
  $('pref').onclick = () => openPrefs(1500);
  $('acc').onclick = () => {
    set('scelta', 'si');
    set('_ga_PROVA', uid());
    localStorage.setItem('_hjid', uid());
    hit('accetta');
    close();
  };
  $('rej').onclick = () => {
    set('scelta', 'no');
    if (opt.viola !== undefined) {
      set('_ga_PROVA', uid());
      set('_fbp', `fb.1.${Date.now()}.1`);
      localStorage.setItem('_hjid', uid());
      hit('rifiuta');
    }
    close();
  };
  $('rivedi').onclick = (e) => { e.preventDefault(); openPrefs(0); };
  if (!get('scelta')) banner.style.display = 'block';
})();
