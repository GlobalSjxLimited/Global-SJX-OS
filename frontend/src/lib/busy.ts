/**
 * Global "working…" feedback for every action, with no per-component wiring.
 *
 *  1. The button (or submit button) the user just clicked gets a spinner and is disabled
 *     for as long as the API call it triggered is in flight — so Approve / Reject / Save /
 *     Delete / Pay … can't be double-clicked and always show progress, however slow the API is.
 *  2. If a write is still running after a moment, a small "Working…" pill appears bottom-right
 *     (covers actions that aren't buttons, e.g. a row click or Enter-to-submit). After a longer
 *     wait it explains that the server may be waking up (free hosting sleeps when idle).
 */
type Token = { el: HTMLElement | null };

const BUTTONISH = 'button, [role="button"], a.btn, input[type="submit"], input[type="button"]';
const CLICK_WINDOW_MS = 2500; // a click may await a confirm/upload before it fires the request
let lastClick: { el: HTMLElement; at: number } | null = null;
const counts = new WeakMap<HTMLElement, number>();
const prevDisabled = new WeakMap<HTMLElement, boolean>();
let pending = 0;
let pill: HTMLDivElement | null = null;
let showTimer: number | undefined;
let slowTimer: number | undefined;

function remember(el: Element | null) {
  const b = el?.closest?.(BUTTONISH) as HTMLElement | null;
  if (!b || (b as HTMLButtonElement).disabled || b.dataset.noBusy !== undefined) return;
  lastClick = { el: b, at: Date.now() };
}

let installed = false;
export function installBusyFeedback() {
  if (installed || typeof document === 'undefined') return;
  installed = true;
  document.addEventListener('click', (e) => remember(e.target as Element), true);
  document.addEventListener('submit', (e) => { const s = (e as SubmitEvent).submitter; if (s) remember(s); }, true);
  // Enter-to-submit has no click on the button in some browsers — fall back to the form's own submit button.
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    const t = e.target as HTMLElement;
    if (t?.tagName === 'INPUT') remember(t.closest('form')?.querySelector('button[type="submit"], button:not([type])') || null);
  }, true);
}

function markBusy(el: HTMLElement) {
  const n = (counts.get(el) || 0) + 1;
  counts.set(el, n);
  if (n > 1) return;
  prevDisabled.set(el, !!(el as HTMLButtonElement).disabled);
  el.classList.add('is-busy');
  el.setAttribute('aria-busy', 'true');
  if ('disabled' in el) (el as HTMLButtonElement).disabled = true;
}

function unmark(el: HTMLElement) {
  const n = (counts.get(el) || 1) - 1;
  counts.set(el, n);
  if (n > 0) return;
  el.classList.remove('is-busy');
  el.removeAttribute('aria-busy');
  if ('disabled' in el) (el as HTMLButtonElement).disabled = !!prevDisabled.get(el);
}

function ensurePill() {
  if (pill) return pill;
  pill = document.createElement('div');
  pill.className = 'busy-pill';
  pill.setAttribute('role', 'status');
  pill.setAttribute('aria-live', 'polite');
  pill.innerHTML = '<span class="busy-pill-spin"></span><span class="busy-pill-text">Working…</span>';
  document.body.appendChild(pill);
  return pill;
}

function pillOn() {
  window.clearTimeout(showTimer); window.clearTimeout(slowTimer);
  showTimer = window.setTimeout(() => {
    const p = ensurePill();
    (p.querySelector('.busy-pill-text') as HTMLElement).textContent = 'Working…';
    p.classList.add('show');
  }, 700);
  slowTimer = window.setTimeout(() => {
    if (pill) (pill.querySelector('.busy-pill-text') as HTMLElement).textContent = 'Still working — the server may be waking up, please wait…';
  }, 8000);
}
function pillOff() {
  window.clearTimeout(showTimer); window.clearTimeout(slowTimer);
  pill?.classList.remove('show');
}

/** Called by the axios request interceptor. Returns a token to hand back to `endBusy`. */
export function beginBusy(method: string | undefined, responseType?: string): Token | null {
  const m = (method || 'get').toLowerCase();
  const isWrite = m !== 'get' && m !== 'head' && m !== 'options';
  if (!isWrite && responseType !== 'blob') return null; // plain reads keep their own page skeletons
  let el: HTMLElement | null = null;
  if (lastClick && Date.now() - lastClick.at < CLICK_WINDOW_MS && lastClick.el.isConnected) {
    el = lastClick.el;
    markBusy(el);
  }
  pending += 1;
  if (pending === 1) pillOn();
  return { el };
}

export function endBusy(t: Token | null | undefined) {
  if (!t) return;
  if (t.el) unmark(t.el);
  pending = Math.max(0, pending - 1);
  if (pending === 0) pillOff();
}
