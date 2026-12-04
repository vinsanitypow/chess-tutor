// Splitting a card's items into pages that fit the panel. Pure: the UI measures the
// items and the page area and hands the numbers in, so a tall phone shows more per
// page and a small one fewer.

/**
 * Greedy pages: items in order, a new page when the next item would not fit. An
 * item taller than the page gets a page of its own.
 * @param {number[]} heights  each item's height, px
 * @param {number} avail  the page area's height, px
 * @param {number} [gap]  space between items on a page, px
 * @param {{ firstMax?: number | null, breaks?: number[], cont?: boolean[] }} [o]
 *   `firstMax`: items on the first page at most; `breaks`: items that start a new page;
 *   `cont`: items that continue the one before (they don't count toward firstMax)
 * @returns {number[][]}  item indexes per page (at least one page)
 */
export function paginate(heights, avail, gap = 0, { firstMax = null, breaks = [], cont = [] } = {}) {
  const pages = [];
  let cur = [];
  let used = 0;
  heights.forEach((h, i) => {
    const need = cur.length ? used + gap + h : h;
    const full = !pages.length && firstMax && !cont[i] && cur.filter((j) => !cont[j]).length >= firstMax;
    if (cur.length && (need > avail || full || breaks.includes(i))) {
      pages.push(cur);
      cur = [];
      used = 0;
    }
    used = cur.length ? used + gap + h : h;
    cur.push(i);
  });
  pages.push(cur);
  return pages;
}

/**
 * A rough item height for when nothing can be measured (Node tests): lines of text
 * at an average character width, plus a button row for items with buttons.
 * @param {{ texts: string[], label?: string, line?: string, book?: any[], leads?: any }} item
 * @param {{ width: number, font?: number, lineHeight?: number, pad?: number, button?: number }} o
 */
export function estimateHeight(item, { width, font = 15, lineHeight = 1.35, pad = 8, button = 40 }) {
  const perLine = Math.max(10, Math.floor(width / (font * 0.52)));
  const chars = (s) => s.length;
  let lines = 0;
  item.texts.forEach((t, i) => (lines += Math.ceil((chars(t) + (i === 0 && item.label ? item.label.length + 2 : 0)) / perLine)));
  const buttons = item.line || item.book?.length || item.leads ? button + 4 : 0;
  return Math.ceil(lines * font * lineHeight + pad + buttons);
}
