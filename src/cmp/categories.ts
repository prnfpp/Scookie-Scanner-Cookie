import type { Page } from 'playwright';
import { readToggles } from './analysis.js';
import { waitFor, type OnGesture } from './dom.js';
import { consentFrames } from './heuristic.js';

/** Categorie necessarie: alcuni pannelli le mostrano con un interruttore bloccato solo nell'aspetto. */
const NECESSARY = /\b(tecnic[oi]|necessar[io]|essenzial[ei]|indispensabil[ei]|necessary|essential|required)\b/i;

/** Interruttori delle categorie nel centro preferenze di OneTrust. */
const OT_SWITCHES = '#onetrust-pc-sdk input.category-switch-handler[id^="ot-group-id-"]';

/**
 * OneTrust con il centro preferenze a schede: l'interruttore di una categoria è sullo schermo solo dopo aver aperto la
 * sua scheda, come fa un utente. Con le categorie già in vista non fa nulla.
 */
export async function showOneTrustCategory(page: Page, id: string): Promise<void> {
  const input = page.locator(`#onetrust-pc-sdk input[id="ot-group-id-${id}"]`).first();
  const seen = () => input.evaluate((e) => [e, ...Array.from((e as HTMLInputElement).labels ?? [])].some((x) => x.getBoundingClientRect().width > 0)).catch(() => false);
  if (!(await input.count()) || (await seen())) return;
  await page.locator(`#onetrust-pc-sdk [data-optanongroupid="${id}"] .category-menu-switch-handler`).first().click({ timeout: 2000 }).catch(() => {});
  await waitFor(seen, 1500, 100);
}

const oneTrustOn = (page: Page) =>
  page
    .evaluate((sel) => {
      const pc = document.querySelector('#onetrust-pc-sdk');
      if (!pc || pc.getBoundingClientRect().height < 1 || getComputedStyle(pc).display === 'none') return [];
      return (Array.from(document.querySelectorAll(sel)) as HTMLInputElement[]).filter((i) => i.checked && !i.disabled).map((i) => i.id.replace('ot-group-id-', ''));
    }, OT_SWITCHES)
    .catch(() => [] as string[]);

const genericOn = async (page: Page) => {
  const out: { frame: Awaited<ReturnType<typeof consentFrames>>[number]['frame']; index: number; label: string }[] = [];
  for (const { frame, scoped } of await consentFrames(page)) {
    for (const t of await readToggles(frame, scoped).catch(() => [])) if (t.checked && !t.disabled && t.index !== undefined && !NECESSARY.test(t.label)) out.push({ frame, index: t.index, label: t.label });
  }
  return out;
};

/** Ci sono categorie attive e modificabili nel pannello delle preferenze aperto? */
export async function categoriesOn(page: Page): Promise<boolean> {
  return (await oneTrustOn(page)).length > 0 || (await genericOn(page)).length > 0;
}

/**
 * Spegne le categorie attive e modificabili del pannello aperto, prima di salvarlo: "Conferma le mie scelte" con gli
 * interruttori accesi registra un consenso, non un rifiuto. Ritorna i passi eseguiti.
 */
export async function turnOffCategories(page: Page, gesture?: OnGesture): Promise<string[]> {
  const steps: string[] = [];
  for (const id of await oneTrustOn(page)) {
    await showOneTrustCategory(page, id);
    const input = page.locator(`#onetrust-pc-sdk input[id="ot-group-id-${id}"]`).first();
    const name = await input.evaluate((e) => document.getElementById(e.getAttribute('aria-labelledby') ?? '')?.textContent?.trim() ?? '').catch(() => '');
    await gesture?.('scelta');
    await input.setChecked(false, { force: true, timeout: 2000 }).catch(() => input.evaluate((e) => (e as HTMLElement).click()).catch(() => {}));
    steps.push(`disattivazione di "${name || id}"`);
  }
  for (const t of await genericOn(page)) {
    const el = t.frame.locator(`[data-scookie-t="${t.index}"]`).first();
    await gesture?.('scelta');
    // la casella vera è spesso nascosta dietro un interruttore grafico: il click da script la cambia comunque
    await el.click({ timeout: 1500 }).catch(() => el.evaluate((n) => (n as HTMLElement).click()).catch(() => {}));
    steps.push(`disattivazione di "${t.label}"`);
  }
  return steps;
}
