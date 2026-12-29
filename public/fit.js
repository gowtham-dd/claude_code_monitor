// Nothing on this page scrolls. Lists show as many rows as fit and long text is split into
// pages, both with buttons to move on.
import { h } from './app.js';

const starts = new Map(); // list -> first row of each page visited so far
export const goTo = (key, i) => starts.set(key, i ? [0, i] : [0]);

/** A list that fills its box. draw(row) returns an element. wrap builds a table around the rows. */
export function list(key, rows, draw, { wrap, empty = 'Nothing here yet.', newest = false } = {}) {
  const body = wrap ? h('tbody') : h('div', { class: 'rows' });
  const box = h('div', { class: 'fit' }, wrap ? wrap(body) : body);
  const nav = h('div', { class: 'pager' });
  const el = h('div', { class: 'fitlist' }, box, nav);
  const lay = () => {
    if (!box.clientHeight) return;
    if (!starts.has(key)) starts.set(key, [0]);
    const stack = starts.get(key);
    while (stack.length > 1 && stack.at(-1) >= rows.length) stack.pop();
    const from = stack.at(-1);
    body.replaceChildren();
    if (!rows.length) { body.append(wrap ? h('tr', null, h('td', { colspan: 9, class: 'sub' }, empty)) : h('p', { class: 'sub' }, empty)); nav.replaceChildren(); return; }
    let n = 0;
    for (let i = from; i < rows.length; i++) {
      const r = draw(rows[i]);
      body.append(r);
      if (box.scrollHeight > box.clientHeight + 1 && n) { r.remove(); break; }
      n++;
    }
    const to = from + n;
    const step = (label, off, go, k) => h('button', { type: 'button', class: 'more flat', 'data-k': `${key}-${k}`, disabled: off, onclick: () => { go(); lay(); (nav.querySelector(`[data-k="${key}-${k}"]:not(:disabled)`) ?? nav.querySelector('button:not(:disabled)'))?.focus(); } }, label);
    nav.replaceChildren(...(from || to < rows.length ? [step(newest ? 'Newer' : 'Previous', !from, () => stack.pop(), 'a'), h('span', { class: 'sub' }, `${from + 1} to ${to} of ${rows.length}`), step(newest ? 'Older' : 'Next', to >= rows.length, () => stack.push(to), 'b')] : []));
  };
  new ResizeObserver(lay).observe(box);
  el.lay = lay;
  return el;
}

/** Any content, split into pages of columns. wide: smallest column width, or null for one column. */
export function pages(kids, wide = null) {
  const flow = h('div', { class: 'flow' }, kids);
  const box = h('div', { class: 'fit', tabindex: '0' }, flow);
  const nav = h('div', { class: 'pager' });
  const el = h('div', { class: 'fitlist' }, box, nav);
  let at = 0, count = 1;
  const show = () => {
    const w = box.clientWidth;
    flow.style.transform = `translateX(${-at * (w + 28)}px)`;
    nav.replaceChildren(...(count > 1 ? [h('button', { type: 'button', class: 'more flat', disabled: !at, onclick: () => { at--; show(); } }, 'Previous'), h('span', { class: 'sub' }, `Page ${at + 1} of ${count}`), h('button', { type: 'button', class: 'more flat', disabled: at >= count - 1, onclick: () => { at++; show(); } }, 'Next')] : []));
  };
  const lay = () => {
    const w = box.clientWidth, ht = box.clientHeight;
    if (!w || !ht) return;
    const cols = wide ? Math.max(1, Math.floor((w + 28) / (wide + 28))) : 1;
    flow.style.columnWidth = `${(w - 28 * (cols - 1)) / cols}px`;
    flow.style.height = `${ht}px`;
    count = Math.max(1, Math.ceil((flow.scrollWidth + 28 - 2) / (w + 28)));
    at = Math.min(at, count - 1);
    show();
  };
  new ResizeObserver(lay).observe(box);
  el.lay = lay;
  // Tabbing to something on another page must bring that page along.
  box.addEventListener('scroll', () => { box.scrollLeft = 0; box.scrollTop = 0; });
  flow.addEventListener('focusin', (e) => { const x = e.target.getBoundingClientRect().left - flow.getBoundingClientRect().left; const p = Math.floor(x / (box.clientWidth + 28)); if (p !== at && p >= 0 && p < count) { at = p; show(); } });
  return el;
}

// ---- a sheet over the screen, for reading something in full
let back = null;
const sheet = document.querySelector('#sheet');
export function openSheet(title, sub, body, actions = []) {
  if (sheet.hidden) back = document.activeElement;
  sheet.replaceChildren(h('div', { class: 'sheet-in', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
    h('div', { class: 'head' }, h('div', null, h('h2', { class: 'big' }, title), sub && h('p', { class: 'sub' }, sub)), h('div', { class: 'filters' }, actions, h('button', { type: 'button', class: 'more flat', id: 'shut', onclick: closeSheet }, 'Close'))), body));
  sheet.hidden = false;
  sheet.querySelector('#shut').focus();
}
export function closeSheet() { sheet.hidden = true; sheet.replaceChildren(); back?.focus?.(); dispatchEvent(new Event('sheetclosed')); }
sheet.addEventListener('click', (e) => { if (e.target === sheet) closeSheet(); });
addEventListener('keydown', (e) => { if (e.key === 'Escape' && !sheet.hidden) closeSheet(); });
