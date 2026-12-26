import type { Frame, Page } from 'playwright';
import type { ChoiceLayer } from '../types.js';
import { CMP_CONTAINERS, CMP_FRAME_URL } from './containers.js';
import { withTimeout } from '../util/misc.js';
import { categoriesOn, turnOffCategories } from './categories.js';
import { describeElement, frames, press, waitFor, type Gesture, type OnGesture } from './dom.js';
import type { Choice, ChoiceResult } from './types.js';

// Testi dei pulsanti (italiano e inglese). Il confronto avviene sul testo intero, normalizzato.
export const TEXTS = {
  reject:
    /^(?:[x×✕✖] )?(rifiut[ao]( tutt[ioe])?( i)?( cookies?)?( e chiudi| e continua| e prosegui| non (necessari|tecnici|essenziali)| opzionali)?|revoc(a|hi)( il)?( mio| tuo| suo)? consenso|withdraw( your| my)? consent|rifiuto|rifiutare|declinare|nega( tutt[ioe])?|non accetto|non acconsento|((accetta|consenti|usa|utilizza|accetto) )?(solo|soltanto) (i |quelli )?(cookies? )?(strettamente )?(necessari|tecnici|essenziali|indispensabili)|accetta (i )?(soli )?cookies? (tecnici|necessari|essenziali)|continua senza accettare|prosegui senza accettare|reject( all)?( cookies)?|(i )?decline( all)?( cookies)?|deny( all)?|refuse( all)?|((accept|allow|use) )?only (strictly )?(necessary|essential)( cookies)?|(accept|allow|use) (strictly )?(necessary|essential)( cookies)?( only)?|(strictly )?(necessary|essential)( cookies)? only|(reject|decline) (all )?(non-?(essential|necessary)|optional)( cookies)?|continue without accepting|no,? (thanks|grazie))$/i,
  accept:
    /^(accett[ao]( tutt[ioe])?( i)?( cookies?)?( e chiudi| e continua| e prosegui)?|s[iì],? accetto|yes,? i (accept|agree)|consent and (continue|close)|acconsento( e (continua|prosegui|chiudi))?|consenti( tutt[ioe])?|ok|va bene|ho capito|accept( all)?( cookies)?|allow( all)?( cookies)?|accept and (continue|close)|agree( and close)?|i agree|got it|(continua|prosegui) accettando( tutt[ioe])?|accettare|ok (for|per) me|that['’]s ok)$/i,
  preferences:
    /(personalizza|impostazion|preferenz|\bpreferences\b|gestisci|gestione|configura|(seleziona|scegli)( quali)? (i )?cookies?|(mostra|visualizza|vedi) (i )?dettagli|(maggiori|altre|più) opzioni|opzioni (sui |dei )?cookies?|customi[sz]e|configure|\bsettings\b|\bmanage\b|show details|let me choose|(lasciami|fammi) scegliere|scelgo io|more options|options)/i,
  /**
   * Testi generici che in alcuni banner aprono le preferenze (es. Avacy "Maggiori informazioni") ma che altrove sono
   * link all'informativa: valgono come preferenze solo se l'elemento non porta a un'altra pagina (vedi isPreferences).
   */
  preferencesIfButton: /^(maggiori informazioni|più informazioni|ulteriori informazioni|scopri di più|more info(rmation)?|learn more)$/i,
  preferencesReject: /^(rifiut[ao]( tutt[ioe])?( i)?( cookies?)?|nega( tutt[ioe])?|reject( all)?|deny( all)?|decline( all)?)$/i,
  preferencesSave:
    /^((accetta|consenti|acconsenti ai|accept|allow) (la |le |i )?(cookies? )?(selezion(e|ati|ate)|selected|selection)|salva( e chiudi| e esci| e continua| e prosegui)?( le)?( mie)?( preferenze| scelte| impostazioni| selezion[ei])?|conferma( le)?( mie)?( scelte| selezion[ei]| preferenze)?|save( and close| and exit)?( my)?( preferences| settings| choices)?|confirm( my)?( choices| selection)?)$/i,
  /**
   * Più ampio di preferencesSave: usato solo per cercare un secondo pulsante di salvataggio quando "Rifiuta tutto"
   * nelle preferenze ha solo spento gli interruttori, senza chiudere il banner (es. "Salva e abbonati").
   */
  saveLike: /^(salva|conferma|applica|invia|continua|prosegui|ok|save|confirm|apply|submit|continue)\b.{0,40}$/i,
  // anche le etichette per l'accessibilità, es. "Dismiss cookie banner", "Chiudi il banner dei cookie"
  close: /^(×|✕|✖|✗|x|chiudi|close|dismiss)$|^(chiudi|close|dismiss)\b.{0,40}\b(banner|cookies?|avviso|messaggio|finestra|dialog(o|ue)?|popup|notice)\b( (di|del|dei|sui) .{1,25})?$/i,
};

/**
 * Il salvataggio porta a un'offerta a pagamento (un "pay or consent wall"): Scookie non la clicca, perché non
 * eseguirebbe un rifiuto gratuito ma il primo passo di un acquisto o di un abbonamento.
 */
export const PAYWALL_TEXT = /abbona(?:t|ment)|iscriv|subscri|premium|upgrade|acquist|\bpay\b|payment|checkout|carrello|\bcart\b/i;

/** Comando che apre le preferenze: testo esplicito, oppure testo generico su un pulsante che non è un link a una pagina. */
export function isPreferences(c: { text: string; href?: string | null }): boolean {
  if (TEXTS.preferences.test(c.text)) return true;
  if (!TEXTS.preferencesIfButton.test(c.text)) return false;
  return !c.href || /^javascript:|#$/i.test(c.href);
}

export interface Candidate {
  index: number;
  text: string;
  /** Indirizzo, se l'elemento è un link. */
  href?: string | null;
  frame: Frame;
}

const SCAN_ATTR = 'data-scookie-c';

/**
 * Ruolo di un frame per l'analisi del banner:
 * - main: la pagina;
 * - cmp: iframe del gestore del consenso (indirizzo di un CMP noto, oppure iframe sovrapposto alla pagina come un
 *   banner): il documento intero è interfaccia di consenso;
 * - other: contenuto del sito incorporato in linea (video, mappe, calendari). Non fa parte del banner: vi si cerca
 *   un banner solo se il documento del frame ne contiene uno sovrapposto.
 */
export type FrameRole = 'main' | 'cmp' | 'other';

export async function frameRole(frame: Frame): Promise<FrameRole> {
  if (frame === frame.page().mainFrame()) return 'main';
  let path = frame.url();
  try {
    const u = new URL(path);
    path = u.hostname + u.pathname;
  } catch {
    // about:blank, srcdoc
  }
  if (CMP_FRAME_URL.test(path)) return 'cmp';
  const el = await frame.frameElement().catch(() => null);
  if (!el) return 'other';
  const overlay = await el
    .evaluate((e) => {
      for (let n: Element | null = e as Element; n && n !== document.body && n !== document.documentElement; n = n.parentElement) {
        const s = getComputedStyle(n);
        if (s.position === 'fixed' || s.position === 'sticky' || n.getAttribute('role') === 'dialog' || n.getAttribute('aria-modal') === 'true' || n.tagName === 'DIALOG') return true;
      }
      return false;
    })
    .catch(() => false);
  await el.dispose().catch(() => {});
  return overlay ? 'cmp' : 'other';
}

/**
 * Cerca i banner visibili nella pagina (anche dentro iframe e shadow DOM) e i loro elementi cliccabili.
 * Se è visibile il contenitore di un gestore noto, il banner è quel contenitore e nient'altro; altrimenti sono gli
 * elementi sovrapposti alla pagina con un testo sul consenso. Gli elementi trovati vengono marcati con un attributo
 * data-* per poterli cliccare; l'attributo non altera il comportamento della pagina.
 */
async function scanFrame(frame: Frame, role: FrameRole): Promise<{ banner: boolean; candidates: Candidate[] }> {
  try {
    // Un frame che non risponde (es. a metà di una navigazione) non deve bloccare la sessione
    const res = await withTimeout(frame.evaluate(
      ({ attr, wholeDocument, known, commands }) => {
        const all: Element[] = [];
        const walk = (root: Document | ShadowRoot) => {
          for (const el of Array.from(root.querySelectorAll('*'))) {
            all.push(el);
            if (el.shadowRoot) walk(el.shadowRoot);
          }
        };
        walk(document);
        // I marcatori di una scansione precedente renderebbero ambigui gli indici.
        for (const el of all) el.removeAttribute(attr);
        const visible = (el: Element) => {
          const r = el.getBoundingClientRect();
          const s = getComputedStyle(el);
          return r.width > 1 && r.height > 1 && s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0.05;
        };
        // Pulsante trasparente sovrapposto alla sua etichetta (es. Amazon: <input type="submit" value="Rifiuta"> con
        // opacità 0.01 dentro un riquadro visibile): l'utente vede e clicca il riquadro, quindi il comando è visibile.
        const visibleControl = (el: Element) => {
          if (visible(el)) return true;
          const parent = el.parentElement;
          if (!el.matches('input[type="submit"], input[type="button"], button') || !parent || !visible(parent)) return false;
          const r = el.getBoundingClientRect();
          const s = getComputedStyle(el);
          return r.width > 1 && r.height > 1 && s.visibility !== 'hidden' && s.display !== 'none';
        };
        // Un elemento fisso o un iframe portato fuori dallo schermo (es. il modulo di una newsletter in attesa di comparire,
        // un pannello chiuso facendolo scorrere via) non è un banner visibile
        const onScreen = (el: Element) => {
          const r = el.getBoundingClientRect();
          if (r.right <= 1 || r.left >= innerWidth - 1) return false;
          for (let n: Element | null = el; n; n = n.parentElement) if (getComputedStyle(n).position === 'fixed') return r.bottom > 1 && r.top < innerHeight - 1;
          return true;
        };
        const kw = /cookie|consenso|consent|tracciament|privacy/i;
        // innerText si ferma ai componenti con shadow DOM: un banner fatto di componenti annidati (nuovo banner di iubenda)
        // risulterebbe vuoto. Il testo di ogni shadow root si aggiunge a quello dell'elemento.
        const textOf = (el: Element): string => {
          const own = ((el as HTMLElement).innerText ?? el.textContent ?? '').trim();
          const parts = own ? [own] : [];
          const deep = (root: Element | ShadowRoot) => {
            for (const e of [...(root instanceof Element ? [root] : []), ...Array.from(root.querySelectorAll('*'))]) {
              if (!e.shadowRoot) continue;
              for (const c of Array.from(e.shadowRoot.children)) if (!/^(STYLE|SCRIPT)$/.test(c.tagName)) parts.push(((c as HTMLElement).innerText ?? '').trim());
              deep(e.shadowRoot);
            }
          };
          deep(el);
          return parts.filter(Boolean).join(' ');
        };
        // Contenitori dei gestori noti visibili: solo i più esterni
        const knownShown = known.flatMap((sel) => Array.from(document.querySelectorAll(sel))).filter(visible);
        let banners = knownShown.filter((el) => !knownShown.some((o) => o !== el && o.contains(el)));
        if (!banners.length) {
          banners = all.filter((el) => {
            const s = getComputedStyle(el);
            const overlay =
              s.position === 'fixed' || s.position === 'sticky' || el.getAttribute('role') === 'dialog' ||
              el.getAttribute('aria-modal') === 'true' || el.tagName === 'DIALOG';
            if (!overlay || !visible(el) || !onScreen(el)) return false;
            // un singolo pulsante fluttuante (es. "Gestisci consenso" dopo la scelta) non è un banner
            if (el.matches('button, a, [role="button"], input')) return false;
            const t = textOf(el);
            // Un pannello di preferenze con molte finalità e fornitori (TCF) può superare largamente i 5.000
            // caratteri già nel primo livello visibile, senza bisogno di espandere nulla: un limite troppo basso lo
            // esclude, lasciando come unico candidato un elemento estraneo (es. testo fuori schermo per lettori
            // di schermo) che corrisponde per caso e non contiene alcun pulsante.
            return t.length < 20000 && kw.test(t);
          });
          // Un menu o una testata fissa con la voce "Privacy", o la finestra di accesso con il link all'informativa, non
          // sono il banner. Se tra i riquadri ce n'è uno con un comando di consenso è quello; senza comandi riconosciuti
          // si tiene solo un riquadro che parla di cookie o consenso e non è un menu (testi in lingue non previste)
          const cmdRe = new RegExp(commands, 'i');
          const hasCommand = (b: Element) => {
            const btns: Element[] = [];
            const collect = (root: Element | ShadowRoot) => {
              btns.push(...Array.from(root.querySelectorAll('button, a, [role="button"], input[type="button"], input[type="submit"]')));
              for (const e of Array.from(root.querySelectorAll('*'))) if (e.shadowRoot) collect(e.shadowRoot);
            };
            collect(b);
            if (b.shadowRoot) collect(b.shadowRoot);
            return btns.some((e) => cmdRe.test((textOf(e) || (e as HTMLInputElement).value || '').replace(/\s+/g, ' ').trim()));
          };
          const isMenu = (b: Element) => !!b.closest('header, nav, [role="navigation"], [role="menu"]') || !!b.querySelector('nav, [role="navigation"], [role="menubar"]');
          // finestra con campi da compilare (newsletter, accesso) e la nota privacy
          const isForm = (b: Element) => !!b.querySelector('input[type="email"], input[type="text"], input[type="tel"], input[type="password"], input:not([type]), textarea');
          const own = banners.filter(hasCommand);
          banners = own.length ? own : banners.filter((b) => !isMenu(b) && !isForm(b) && /cookie|\bconsenso\b|\bconsent\b|tracciament/i.test(textOf(b)));
        }
        // In un iframe dedicato al consenso il banner è l'intero documento.
        if (!banners.length && wholeDocument && document.body && kw.test(textOf(document.body)) && visible(document.body)) banners = [document.body];
        const out: { index: number; text: string; href: string | null }[] = [];
        let i = 0;
        const seen = new Set<Element>();
        for (const b of banners) {
          const inner: Element[] = [];
          const collect = (root: Element | ShadowRoot) => {
            for (const el of Array.from(root.querySelectorAll('button, a, [role="button"], input[type="button"], input[type="submit"]'))) inner.push(el);
            for (const el of Array.from(root.querySelectorAll('*'))) if (el.shadowRoot) collect(el.shadowRoot);
          };
          collect(b);
          if (b.shadowRoot) collect(b.shadowRoot);
          for (const el of inner) {
            if (seen.has(el) || !visibleControl(el)) continue;
            seen.add(el);
            const raw = textOf(el) || (el as HTMLInputElement).value || el.getAttribute('aria-label') || el.getAttribute('title') || '';
            const text = raw.replace(/\s+/g, ' ').replace(/[›»→>]+$/, '').trim();
            if (!text || text.length > 80) continue;
            el.setAttribute(attr, String(i));
            const href = el.tagName === 'A' ? (el as HTMLAnchorElement).href || null : null;
            out.push({ index: i++, text, href });
            const aria = el.getAttribute('aria-label');
            // l'etichetta che ripete il testo e aggiunge l'effetto ("…, Apre la finestra di dialogo") non è un altro comando
            if (aria && aria.trim().toLowerCase() !== text.toLowerCase() && !aria.trim().toLowerCase().startsWith(`${text.toLowerCase()},`)) out.push({ index: i - 1, text: aria.trim(), href });
          }
        }
        return { banner: banners.length > 0, candidates: out };
      },
      { attr: SCAN_ATTR, wholeDocument: role === 'cmp', known: CMP_CONTAINERS, commands: [TEXTS.accept, TEXTS.reject, TEXTS.preferencesReject, TEXTS.preferencesSave].map((r) => `(?:${r.source})`).join('|') },
    ), 10000, 'scansione del frame');
    return { banner: res.banner, candidates: res.candidates.map((c) => ({ ...c, frame })) };
  } catch {
    return { banner: false, candidates: [] };
  }
}

export async function scan(page: Page): Promise<{ banner: boolean; candidates: Candidate[] }> {
  let banner = false;
  const candidates: Candidate[] = [];
  for (const f of frames(page)) {
    const r = await scanFrame(f, await frameRole(f).catch(() => 'other' as const));
    banner ||= r.banner;
    candidates.push(...r.candidates);
  }
  return { banner, candidates };
}

/**
 * Frame da cui leggere gli interruttori delle categorie: la pagina (solo dentro l'interfaccia di consenso), gli
 * iframe del gestore (per intero) e gli altri iframe solo se contengono il banner trovato dalla scansione.
 */
export async function consentFrames(page: Page, candidates?: Candidate[]): Promise<{ frame: Frame; scoped: boolean }[]> {
  const out: { frame: Frame; scoped: boolean }[] = [];
  for (const f of frames(page)) {
    const role = await frameRole(f).catch(() => 'other' as const);
    if (role === 'main') out.push({ frame: f, scoped: true });
    else if (role === 'cmp') out.push({ frame: f, scoped: false });
    else if (candidates?.some((c) => c.frame === f)) out.push({ frame: f, scoped: true });
  }
  return out;
}

export async function heuristicBannerVisible(page: Page): Promise<boolean> {
  return (await scan(page)).banner;
}

/**
 * Dopo una scelta: il banner è ancora lì solo se propone ancora una scelta. Altri riquadri che parlano di cookie (es. la
 * barra "Hai rifiutato i cookie: abbonati" di Le Monde) non sono il banner rimasto aperto.
 */
export async function choiceStillOffered(page: Page): Promise<boolean> {
  return (await scan(page)).candidates.some((c) => TEXTS.accept.test(c.text) || TEXTS.reject.test(c.text) || TEXTS.preferencesSave.test(c.text) || (isPreferences(c) && !c.href));
}

/** Clicca un candidato e ritorna la descrizione dell'elemento cliccato. */
export async function clickCandidate(c: Candidate, kind: Gesture, gesture?: OnGesture): Promise<string> {
  const loc = c.frame.locator(`[${SCAN_ATTR}="${c.index}"]`).first();
  const label = await describeElement(loc);
  await press(loc, kind, gesture);
  return label;
}

function pick(candidates: Candidate[], re: RegExp): Candidate | undefined {
  return candidates.find((c) => re.test(c.text));
}

/** Lo stesso comando dopo un'altra scansione: gli interruttori appena cambiati possono aver ridisegnato il pannello. */
async function freshCandidate(page: Page, c: Candidate): Promise<Candidate> {
  return (await scan(page)).candidates.find((x) => x.text === c.text && x.frame === c.frame) ?? c;
}

const done = (layer: ChoiceLayer, ...labels: string[]): ChoiceResult => ({
  ok: true,
  layer,
  via: 'click',
  detail: `click su ${labels.join(', poi su ')}`,
  clicked: labels,
});

export async function heuristicChoose(page: Page, choice: Choice, gesture?: OnGesture): Promise<ChoiceResult> {
  const { banner, candidates } = await scan(page);
  if (!banner) return { ok: false, layer: null, via: null, detail: 'nessun banner riconosciuto (elemento sovrapposto con testo su cookie/consenso)' };
  const list = candidates.map((c) => `"${c.text}"`).join(', ');

  if (choice === 'accetta') {
    const c = pick(candidates, TEXTS.accept);
    if (!c) return { ok: false, layer: null, via: null, detail: `pulsante "Accetta" non trovato; pulsanti nel banner: ${list || 'nessuno'}` };
    return done('primo-livello', await clickCandidate(c, 'scelta', gesture));
  }

  const reject = pick(candidates, TEXTS.reject);
  if (reject) {
    return done('primo-livello', await clickCandidate(reject, 'scelta', gesture));
  }
  // Pannello delle preferenze già aperto (es. riaperto per revocare), con categorie accese: chiuderlo o salvarlo com'è
  // lascerebbe il consenso. Si spengono le categorie e si salva.
  const saveNow = pick(candidates, TEXTS.preferencesSave);
  if (saveNow && (await categoriesOn(page))) {
    const off = await turnOffCategories(page, gesture);
    return done('secondo-livello', ...off, await clickCandidate(await freshCandidate(page, saveNow), 'scelta', gesture));
  }
  const close = pick(candidates, TEXTS.close);
  if (close) {
    return done('chiusura-x', await clickCandidate(close, 'scelta', gesture));
  }
  const prefs = candidates.find(isPreferences);
  if (prefs) {
    const first = await clickCandidate(prefs, 'apertura', gesture);
    let second: Candidate | undefined;
    await waitFor(
      async () => {
        const again = (await scan(page)).candidates;
        second = pick(again, TEXTS.preferencesReject) ?? pick(again, TEXTS.preferencesSave);
        return !!second;
      },
      5000,
      500,
    );
    if (second) {
      // senza "Rifiuta tutto" si salva: prima si spengono le categorie già attive, altrimenti il salvataggio le accetta
      const off = TEXTS.preferencesReject.test(second.text) ? [] : await turnOffCategories(page, gesture);
      if (off.length) second = await freshCandidate(page, second);
      const secondLabel = [...off, await clickCandidate(second, 'scelta', gesture)].join(', poi ');
      // Alcuni pannelli trattano "Rifiuta tutto" come un interruttore collettivo che non chiude da solo il banner:
      // serve un salvataggio a parte, a volte raggiungibile solo passando per un'offerta a pagamento (pay or
      // consent wall). Se il banner resta visibile oltre l'attesa, si cerca un secondo pulsante di salvataggio,
      // diverso dal primo; un testo che rimanda a un pagamento o abbonamento non viene cliccato: Scookie non
      // esegue mai acquisti, e cliccarlo non equivarrebbe comunque a un rifiuto gratuito.
      const closed = await waitFor(async () => !(await heuristicBannerVisible(page)), 2500, 300);
      if (!closed) {
        const again = (await scan(page)).candidates;
        const save = again.find((c) => c.text !== second!.text && TEXTS.saveLike.test(c.text));
        if (save && PAYWALL_TEXT.test(save.text)) {
          return {
            ok: false,
            layer: null,
            via: null,
            detail: `aperte le preferenze con "${prefs.text}", poi su "${secondLabel}", ma il salvataggio porta a un'offerta a pagamento ("${save.text}"): nessun rifiuto gratuito applicato`,
          };
        }
        if (save) {
          return done('secondo-livello', first, secondLabel, await clickCandidate(save, 'scelta', gesture));
        }
        return {
          ok: false,
          layer: null,
          via: null,
          detail: `aperte le preferenze con "${prefs.text}", poi su "${secondLabel}", ma il banner resta visibile e nessun pulsante di salvataggio è stato trovato`,
        };
      }
      return done('secondo-livello', first, secondLabel);
    }
    return { ok: false, layer: null, via: null, detail: `aperte le preferenze con "${prefs.text}" ma nessun pulsante di rifiuto o salvataggio trovato` };
  }
  // Un solo comando che unisce rifiuto e abbonamento, con parole del sito (es. "Subscribe and decline" di El País)
  const paid = candidates.find((c) => PAYWALL_TEXT.test(c.text) && /rifiut|reject|declin|refus|deny|senza accett/i.test(c.text));
  if (paid) return { ok: false, layer: null, via: null, detail: `il rifiuto porta a un'offerta a pagamento ("${paid.text}"): nessun rifiuto gratuito applicato` };
  return { ok: false, layer: null, via: null, detail: `pulsante "Rifiuta" non trovato; pulsanti nel banner: ${list || 'nessuno'}` };
}
