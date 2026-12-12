import type { Frame, Locator, Page } from 'playwright';
import { withTimeout } from '../util/misc.js';

/**
 * Un iframe che non ha ancora caricato nulla (indirizzo vuoto: tipicamente `loading="lazy"` sotto la piega, mai
 * arrivato in vista) non ha un documento: evaluate, count e isVisible su di lui restano in attesa per sempre, senza
 * timeout, e la sessione si ferma fino al tetto di durata. Non contiene niente da leggere: si salta.
 */
export function readableFrame(f: Frame): boolean {
  return !f.isDetached() && f.url() !== '';
}

/** Tutti i frame della pagina con un documento, principale per primo. */
export function frames(page: Page): Frame[] {
  const main = page.mainFrame();
  return [main, ...page.frames().filter((f) => f !== main && readableFrame(f))];
}

/** Primo elemento visibile per il selettore, cercato in tutti i frame (il CSS di Playwright attraversa lo shadow DOM aperto). */
export async function findVisible(page: Page, selector: string): Promise<Locator | null> {
  for (const f of frames(page)) {
    try {
      const loc = f.locator(selector);
      const n = Math.min(await loc.count(), 10);
      for (let i = 0; i < n; i++) {
        const el = loc.nth(i);
        if (await el.isVisible()) return el;
      }
    } catch {
      // frame staccato o selettore non valido in quel contesto
    }
  }
  return null;
}

export async function anyVisible(page: Page, selectors: string[]): Promise<boolean> {
  for (const s of selectors) if (await findVisible(page, s)) return true;
  return false;
}

/**
 * Descrizione leggibile di un elemento, da riportare nel report così com'è:
 * es. pulsante "Rifiuta tutti", link "Continua senza accettare", X di chiusura (etichetta "Chiudi").
 */
export async function describeElement(el: Locator): Promise<string> {
  const info = await el
    .evaluate((n) => {
      const e = n as HTMLElement;
      const text = (e.innerText ?? e.textContent ?? '').replace(/\s+/g, ' ').trim();
      return {
        tag: e.tagName.toLowerCase(),
        role: e.getAttribute('role') ?? '',
        text: text || (e as HTMLInputElement).value || '',
        aria: e.getAttribute('aria-label') ?? e.getAttribute('title') ?? '',
        cls: typeof e.className === 'string' ? e.className : '',
        id: e.id,
      };
    })
    .catch(() => null);
  if (!info) return 'elemento non più presente nella pagina';
  const quoted = (t: string) => `"${t.length > 80 ? `${t.slice(0, 80)}…` : t}"`;
  const isClose = /^(×|✕|✖|x)?$/i.test(info.text) && (/(close|chiud|dismiss)/i.test(`${info.aria} ${info.cls} ${info.id}`) || /^(×|✕|✖|x)$/i.test(info.text));
  if (isClose) return `X di chiusura${info.aria ? ` (etichetta ${quoted(info.aria)})` : ' (senza etichetta)'}`;
  const kind = info.tag === 'a' || info.role === 'link' ? 'link' : 'pulsante';
  if (info.text) return `${kind} ${quoted(info.text)}`;
  return info.aria ? `${kind} senza testo, con etichetta ${quoted(info.aria)}` : `${kind} senza testo né etichetta`;
}

/**
 * Gesto che lo strumento sta per compiere sull'interfaccia del consenso:
 * - apertura: apre le preferenze; l'utente non ha ancora scelto nulla;
 * - scelta: può cambiare il consenso. È il primo di questi gesti a segnare il momento della scelta, anche quando è un
 *   interruttore e il salvataggio viene dopo: alcuni pannelli applicano subito il cambiamento, e ciò che il sito scrive
 *   per effetto di un gesto non deve mai risultare precedente.
 */
export type Gesture = 'apertura' | 'scelta';
/** Da attendere subito prima del gesto: chi raccoglie fotografa lo stato e segna il momento. */
export type OnGesture = (kind: Gesture) => Promise<void>;

/** Attesa massima perché un elemento sia cliccabile, prima di segnare la scelta. */
const CLICKABLE_MS = 5000;

/**
 * Cosa riceverebbe un clic al centro dell'elemento: l'elemento stesso; la sua etichetta (interruttore grafico disegnato
 * sopra la casella: il clic la cambia comunque); qualcos'altro, oppure l'elemento è disattivato o in movimento; nulla,
 * perché l'elemento non ha un riquadro.
 */
export type ClickTarget = 'libero' | 'etichetta' | 'coperto' | 'nascosto';

/**
 * `attempt` dopo il primo prova altre posizioni di scorrimento, come fa il click di Playwright: un pulsante sotto una
 * barra fissa è già "in vista", ma va portato fuori da lì.
 */
async function clickTarget(el: Locator, attempt: number): Promise<ClickTarget> {
  const handle = await el.elementHandle({ timeout: 1000 });
  if (!handle) return 'nascosto';
  try {
    const r = await handle.evaluate(async (node, n) => {
      const e = node as HTMLElement;
      if (n > 0) e.scrollIntoView({ block: (['end', 'center', 'start'] as const)[(n - 1) % 3], behavior: 'instant' });
      const before = e.getBoundingClientRect();
      await new Promise((done) => setTimeout(done, 40));
      const b = e.getBoundingClientRect();
      const at = { x: b.x + b.width / 2, y: b.y + b.height / 2 };
      if (b.width < 1 || b.height < 1 || getComputedStyle(e).visibility === 'hidden') return { state: 'nascosto' as const, ...at };
      const still = b.x === before.x && b.y === before.y && b.width === before.width && b.height === before.height;
      if (!still || e.matches(':disabled') || e.getAttribute('aria-disabled') === 'true') return { state: 'coperto' as const, ...at };
      const target = e.closest('button, a, [role="button"]') ?? e;
      const labels = Array.from((e as HTMLInputElement).labels ?? []) as Element[];
      for (let hit = (e.getRootNode() as Document | ShadowRoot).elementFromPoint(at.x, at.y); hit; hit = hit.parentElement ?? ((hit.getRootNode() as ShadowRoot).host || null)) {
        if (hit === target) return { state: 'libero' as const, ...at };
        if (labels.includes(hit)) return { state: 'etichetta' as const, ...at };
      }
      return { state: 'coperto' as const, ...at };
    }, attempt);
    if (r.state !== 'libero' && r.state !== 'etichetta') return r.state;
    // Banner in un iframe: anche la pagina che lo ospita può coprirlo
    let { x, y } = r;
    for (let f = await handle.ownerFrame(); f?.parentFrame(); f = f.parentFrame()) {
      const host = await f.frameElement();
      const up = await host
        .evaluate(
          (node, p) => {
            const n = node as Element;
            const b = n.getBoundingClientRect();
            const at = { x: b.x + n.clientLeft + p.x, y: b.y + n.clientTop + p.y };
            return { ...at, ok: (n.getRootNode() as Document | ShadowRoot).elementFromPoint(at.x, at.y) === n };
          },
          { x, y },
        )
        .finally(() => host.dispose().catch(() => {}));
      if (!up.ok) return 'coperto';
      ({ x, y } = up);
    }
    return r.state;
  } finally {
    await handle.dispose().catch(() => {});
  }
}

/**
 * Attende che l'elemento sia fermo, attivo e non coperto, senza muovere il mouse (i siti reagiscono anche al passaggio
 * del cursore). Serve a passare questa attesa prima di segnare la scelta: il click di Playwright aspetterebbe le stesse
 * condizioni, ma dopo, e ciò che il sito scrive intanto sembrerebbe successivo alla scelta. Ritorna l'ultimo stato visto.
 */
export async function waitClickable(el: Locator, timeout = CLICKABLE_MS): Promise<ClickTarget> {
  await el.scrollIntoViewIfNeeded({ timeout: Math.min(1000, timeout || 250) }).catch(() => {});
  let state: ClickTarget = 'nascosto';
  let attempt = 0;
  await waitFor(
    async () => {
      state = await withTimeout(clickTarget(el, attempt++), 2000, 'controllo dell\'elemento').catch(() => 'coperto' as const);
      return state === 'libero' || state === 'etichetta';
    },
    timeout,
    100,
  );
  return state;
}

/**
 * Clic su un comando del banner. Prima il click normale, che non colpisce mai un altro elemento; solo se non riesce quello
 * forzato, per gli elementi coperti da un overlay. Con `gesture` l'attesa che l'elemento sia cliccabile precede l'avviso,
 * e l'avviso precede il clic.
 */
export async function press(el: Locator, kind: Gesture, gesture?: OnGesture): Promise<void> {
  let timeout = 5000;
  if (gesture && kind === 'scelta' && (await waitClickable(el)) !== 'libero') {
    // sparito durante l'attesa: nessun clic, quindi nessuna scelta da segnare
    if (!(await el.isVisible().catch(() => false))) throw new Error('il comando non è più visibile');
    // l'attesa c'è già stata: un'ultima prova breve prima del click forzato
    timeout = 1500;
  }
  await gesture?.(kind);
  try {
    await el.click({ timeout });
  } catch {
    // elementi coperti da overlay: il click forzato riproduce comunque l'azione dell'utente sul pulsante
    await el.click({ timeout: 5000, force: true });
  }
}

export interface ClickedElement {
  selector: string;
  /** Descrizione dell'elemento cliccato (testo visibile, tipo). */
  label: string;
}

/** Clicca il primo elemento visibile tra i selettori; ritorna selettore e descrizione dell'elemento. */
export async function clickFirst(page: Page, selectors: string[], kind: Gesture, gesture?: OnGesture): Promise<ClickedElement | null> {
  for (const s of selectors) {
    const el = await findVisible(page, s);
    if (el) {
      const label = await describeElement(el);
      await press(el, kind, gesture);
      return { selector: s, label };
    }
  }
  return null;
}

/** Valuta un'espressione nella pagina principale senza propagare errori. */
export async function safeEval<T>(page: Page, fn: () => T | Promise<T>): Promise<T | null> {
  try {
    return (await page.evaluate(fn)) as T;
  } catch {
    return null;
  }
}

/** Attende che una condizione diventi vera (polling), entro un timeout. */
export async function waitFor(check: () => Promise<boolean>, timeout: number, interval = 250): Promise<boolean> {
  const end = Date.now() + timeout;
  do {
    if (await check()) return true;
    await new Promise((r) => setTimeout(r, interval));
  } while (Date.now() < end);
  return false;
}
