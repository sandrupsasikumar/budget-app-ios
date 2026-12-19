// @ts-check
// Pure budget logic. Mirrors the formulas in the original spreadsheet.
// Dates are plain 'YYYY-MM-DD' strings so they compare correctly as text.

/**
 * @typedef {{ id: string, date: string, category: string, amount: number, description: string,
 *   method: string, notes: string, store: string, split: { total: number, people: number } | null,
 *   receipt: string | null, auto?: string }} Transaction
 *   auto: the subscription or bill id, when it was logged automatically.
 *   amount: positive for spending and income, negative for a refund.
 * @typedef {{ category: string, monthly: number, type: string, notes: string, rollover: boolean }} Budget
 * @typedef {{ id: string, name: string, cost: number, frequency: string, dueDate: string, remind: boolean,
 *   category: string, paidThrough: string, autoLog: boolean, method: string }} Bill
 *   autoLog: log each payment as a transaction by itself on its due date. method: paid with (for autoLog).
 * @typedef {{ id: string, group: string, item?: string, cost: number, people: number }} SharedCost
 * @typedef {{ id: string, name: string, months: number[] }} Tracker
 * @typedef {{ subscriptions: Bill[], bills: Bill[], gifts: SharedCost[], trips: SharedCost[], trackers: Tracker[] }} Recurring
 * @typedef {{ id: string, name: string, target: number, saved: number, targetDate: string }} Goal
 * @typedef {{ expectedIncome: number, warnThreshold: number, theme: string, budgetAlerts: boolean,
 *   billReminders: boolean, remindDaysBefore: number, lastBackup?: string }} Settings
 * @typedef {{ version: number, transactions: Transaction[], budgets: Budget[], categories: string[],
 *   methods: string[], goals: Goal[], settings: Settings, recurring: Recurring }} Data
 */

export const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];
export const MONTHS_SHORT = MONTHS.map((m) => m.slice(0, 3));
export const INCOME = 'Income';

const pad = (n) => String(n).padStart(2, '0');

/** @param {number} year @param {number} month @returns {string} */
export function monthStart(year, month) {
  return `${year}-${pad(month)}-01`;
}

/** @param {number} year @param {number} month @returns {string} */
export function monthEnd(year, month) {
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${year}-${pad(month)}-${pad(last)}`;
}

export function todayString(now = new Date()) {
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** @param {unknown} s @returns {s is string} */
export function isValidDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/** @param {string} s @param {number} days @returns {string} */
export function shiftDate(s, days) {
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
}

// Reads the date formats bank exports use as well as the app's own 'YYYY-MM-DD'. Dates with the
// day first are read the Australian way (19/12/2026), unless that cannot be right (12/19/2026).
// Returns 'YYYY-MM-DD', or null when it is not a real date.
/** @param {unknown} v @returns {string | null} */
export function normalizeDate(v) {
  const s = String(v == null ? '' : v).trim();
  let y, mo, d;
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?!\d)/.exec(s);
  if (m) {
    [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  } else if ((m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})(?!\d)/.exec(s))) {
    const a = Number(m[1]), b = Number(m[2]);
    y = Number(m[3]) + (m[3].length === 2 ? 2000 : 0);
    if (b > 12 && a <= 12) { mo = a; d = b; } else { d = a; mo = b; }
  } else {
    return null;
  }
  const out = `${y}-${pad(mo)}-${pad(d)}`;
  return isValidDate(out) ? out : null;
}

// Typed or imported money: '1,234.50', '$12', '-5', '(5.00)' for minus five. Anything else,
// such as '12abc', is NaN rather than the 12 that parseFloat would give.
/** @param {unknown} v @returns {number} */
export function parseAmount(v) {
  if (typeof v === 'number') return v;
  let t = String(v == null ? '' : v).replace(/[$,\s]/g, '');
  const brackets = /^\((.*)\)$/.exec(t);
  if (brackets) t = `-${brackets[1]}`;
  return /^[-+]?(\d+\.?\d*|\.\d+)$/.test(t) ? Number(t) : NaN;
}

// "+ 0" turns -0 (left over when totals cancel out) into 0.
export const round2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100 + 0;

/** @param {number} n @param {{ sign?: boolean }} [opts] @returns {string} */
export function money(n, { sign = false } = {}) {
  const v = round2(n || 0);
  const abs = Math.abs(v).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const prefix = v < 0 ? '-' : sign && v > 0 ? '+' : '';
  return `${prefix}$${abs}`;
}

export function percent(n, digits = 0) {
  return `${(n * 100).toFixed(digits)}%`;
}

const inRange = (x, start, end) => x.date >= start && x.date <= end;

// Totals per month and category, worked out in one pass and reused by every screen. The
// transaction list is replaced (never changed in place) on every edit, so the list itself is the
// cache key and a new list gets a new index.
const indexCache = new WeakMap();
/** @param {Transaction[]} transactions @returns {Map<string, number>} */
function monthIndex(transactions) {
  let idx = indexCache.get(transactions);
  if (idx) return idx;
  idx = new Map();
  const add = (k, v) => idx.set(k, (idx.get(k) || 0) + v);
  for (const t of transactions) {
    const ym = String(t.date || '').slice(0, 7);
    add(`${ym}|${t.category}`, t.amount);
    add(`${ym}|*`, t.amount);
  }
  indexCache.set(transactions, idx);
  return idx;
}
const ymKey = (y, m) => `${y}-${pad(m)}`;
// One category's total for a month.
const catTotal = (transactions, category, y, m) => monthIndex(transactions).get(`${ymKey(y, m)}|${category}`) || 0;
// Spending (everything except Income) for a month.
const spendTotal = (transactions, y, m) =>
  (monthIndex(transactions).get(`${ymKey(y, m)}|*`) || 0) - catTotal(transactions, INCOME, y, m);
// One category's total from January to the given month.
/** @param {Transaction[]} transactions @param {string} category @param {number} y @param {number} toMonth */
function catYtd(transactions, category, y, toMonth) {
  let t = 0;
  for (let m = 1; m <= toMonth; m++) t += catTotal(transactions, category, y, m);
  return t;
}

export function statusFor(actual, budget, threshold) {
  if (budget === 0 && actual === 0) return '-';
  if (actual > budget) return 'Over budget';
  if (actual >= threshold * budget) return 'Near limit';
  return 'On track';
}

// Rollover: unspent (or overspent) budget from earlier months of the same
// year carries into this month, for categories with rollover switched on.
/** @param {Data} data @param {Budget} b @param {number} year @param {number} month @returns {number} */
export function carryFor(data, b, year, month) {
  if (!b.rollover || month <= 1) return 0;
  const spent = catYtd(data.transactions, b.category, year, month - 1);
  return round2(b.monthly * (month - 1) - spent);
}

export function daysLeftIn(year, month, today) {
  const start = monthStart(year, month), end = monthEnd(year, month);
  const total = Number(end.slice(8));
  if (today > end) return 0;
  if (today < start) return total;
  return total - Number(today.slice(8)) + 1;
}

/** @param {Data} data @param {number} year @param {number} month @param {string} [today] */
export function dashboard(data, year, month, today = todayString()) {
  const { transactions, budgets, settings } = data;
  const start = monthStart(year, month);
  const end = monthEnd(year, month);
  const thr = settings.warnThreshold;
  const daysLeft = daysLeftIn(year, month, today);

  const income = catTotal(transactions, INCOME, year, month);

  const rows = budgets.map((b) => {
    const { actual, carry, available } = categoryMonth(data, b, year, month);
    const ytdActual = catYtd(transactions, b.category, year, month);
    const remaining = round2(available - actual);
    return {
      category: b.category,
      type: b.type,
      rollover: !!b.rollover,
      budget: b.monthly,
      carry,
      available,
      actual: round2(actual),
      remaining,
      perDay: daysLeft > 0 && remaining > 0 ? remaining / daysLeft : 0,
      pctUsed: available <= 0 ? null : actual / available,
      status: statusFor(actual, available, thr),
      ytdActual: round2(ytdActual),
      ytdBudget: b.monthly * month,
    };
  });

  const add = (k) => round2(rows.reduce((a, r) => a + r[k], 0));
  const totals = {
    budget: add('budget'), available: add('available'), actual: add('actual'),
    remaining: add('remaining'), ytdActual: add('ytdActual'), ytdBudget: add('ytdBudget'),
  };
  totals.pctUsed = totals.available <= 0 ? null : totals.actual / totals.available;
  totals.status = statusFor(totals.actual, totals.available, thr);
  totals.perDay = daysLeft > 0 && totals.remaining > 0 ? totals.remaining / daysLeft : 0;

  const spending = totals.actual;
  const net = round2(income - spending);
  const unmatched = round2(spendTotal(transactions, year, month) - spending);

  return {
    start, end, income, spending, net, daysLeft,
    savingsRate: income === 0 ? 0 : net / income,
    rows, totals, unmatched,
  };
}

// What one budget category had and used in a month.
/** @param {Data} data @param {Budget} b @param {number} year @param {number} month */
function categoryMonth(data, b, year, month) {
  const actual = catTotal(data.transactions, b.category, year, month);
  const carry = carryFor(data, b, year, month);
  return { actual, carry, available: round2(b.monthly + carry) };
}

/** @param {Data} data @param {number} year */
export function yearTable(data, year) {
  const out = [];
  for (let m = 1; m <= 12; m++) {
    const income = catTotal(data.transactions, INCOME, year, m);
    const spending = spendTotal(data.transactions, year, m);
    const net = income - spending;
    out.push({ month: m, label: MONTHS_SHORT[m - 1], income: round2(income), spending: round2(spending), net: round2(net), rate: income === 0 ? null : net / income });
  }
  const income = round2(out.reduce((a, r) => a + r.income, 0));
  const spending = round2(out.reduce((a, r) => a + r.spending, 0));
  const net = round2(income - spending);
  return { months: out, total: { income, spending, net, rate: income === 0 ? null : net / income } };
}

/** @param {Data} data @param {number} year */
export function heatmap(data, year) {
  const cats = data.budgets.map((b) => b.category);
  const grid = cats.map((category) => {
    const cells = [];
    for (let m = 1; m <= 12; m++) cells.push(round2(catTotal(data.transactions, category, year, m)));
    return { category, cells, total: round2(cells.reduce((a, v) => a + v, 0)) };
  });
  const max = Math.max(0, ...grid.flatMap((g) => g.cells));
  return { grid, max };
}

// ---- Planned and recurring ----

export function perYear(item) {
  if (item.frequency === 'Monthly') return item.cost * 12;
  if (item.frequency === 'Annually') return item.cost;
  return 0;
}

export function share(item) {
  return item.people > 0 ? item.cost / item.people : 0;
}

export const trackerTotal = (t) => t.months.reduce((a, v) => a + v, 0);

/** @param {Recurring} recurring */
export function planSummary(recurring) {
  const subs = recurring.subscriptions.reduce((a, s) => a + perYear(s), 0);
  const bills = recurring.bills.reduce((a, s) => a + perYear(s), 0);
  const gifts = recurring.gifts.reduce((a, g) => a + share(g), 0);
  const lines = [
    { label: 'Subscriptions', perYear: subs },
    { label: 'Annual bills', perYear: bills },
    { label: 'Gifts and birthdays', perYear: gifts },
    ...recurring.trackers.map((t) => ({ label: t.name || 'Untitled tracker', perYear: trackerTotal(t) })),
  ].map((l) => ({ ...l, perMonth: l.perYear / 12 }));
  const totalYear = lines.reduce((a, l) => a + l.perYear, 0);
  return { lines, totalYear, totalMonth: totalYear / 12 };
}

// ---- CSV (same columns as the Transactions tab, so it pastes straight into Google Sheets) ----

const csvCell = (v) => {
  const s = v == null ? '' : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** @param {Transaction[]} transactions @returns {string} */
export function transactionsToCsv(transactions) {
  const header = ['Date', 'Description', 'Category', 'Amount', 'Payment Method', 'Notes', 'Store'];
  const sorted = [...transactions].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const lines = sorted.map((t) =>
    [t.date, t.description, t.category, t.amount.toFixed(2), t.method, t.notes, t.store || ''].map(csvCell).join(',')
  );
  return [header.join(','), ...lines].join('\n') + '\n';
}

/** @param {string} text @returns {string[][]} */
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') q = false;
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some((v) => v !== '')) rows.push(row);
      row = [];
    } else cell += c;
  }
  row.push(cell);
  if (row.some((v) => v !== '')) rows.push(row);
  return rows;
}

/** @param {string} text @param {string[]} validCategories */
export function csvToTransactions(text, validCategories) {
  const rows = parseCsv(text);
  if (rows.length < 2) return { transactions: [], skipped: 0 };
  const head = rows[0].map((h) => h.trim().toLowerCase());
  const col = (name) => head.indexOf(name);
  const iDate = col('date'), iDesc = col('description'), iCat = col('category'),
    iAmt = col('amount'), iMeth = col('payment method'), iNotes = col('notes'), iStore = col('store');
  if (iDate < 0 || iCat < 0 || iAmt < 0) throw new Error('CSV needs Date, Category and Amount columns');
  const byName = new Map(validCategories.map((c) => [c.toLowerCase(), c]));
  const cell = (r, i) => (i >= 0 ? String(r[i] || '').trim() : '');
  const parsed = [];
  let skipped = 0, uncategorised = 0;
  for (const r of rows.slice(1)) {
    const date = normalizeDate(r[iDate]);
    const amount = parseAmount(r[iAmt]);
    if (!date || Number.isNaN(amount)) { skipped++; continue; }
    // Rows whose category is not in the budget are kept in Uncategorised, with the original name in the notes.
    const raw = cell(r, iCat);
    let category = byName.get(raw.toLowerCase());
    let notes = cell(r, iNotes);
    if (!category) {
      category = FALLBACK_CATEGORY;
      uncategorised++;
      if (raw) notes = [notes, `Category in file: ${raw}`].filter(Boolean).join('. ');
    }
    parsed.push({
      date, amount, category, notes,
      description: cell(r, iDesc), method: cell(r, iMeth), store: cell(r, iStore),
    });
  }
  // This app (and its own export) writes spending as positive and refunds as negative. Many banks
  // do the opposite, so when most spending rows are negative, read the whole file the bank's way.
  const spend = parsed.filter((t) => t.category !== INCOME && t.amount !== 0);
  const flip = spend.length > 0 && spend.filter((t) => t.amount < 0).length > spend.length / 2;
  const transactions = parsed.map((t) => ({
    ...t, amount: round2(t.category === INCOME ? Math.abs(t.amount) : flip ? -t.amount : t.amount),
  }));
  return { transactions, skipped, uncategorised };
}

let counter = 0;
export function newId() {
  counter += 1;
  return `t${Date.now().toString(36)}${counter}${Math.random().toString(36).slice(2, 6)}`;
}

// ---- Version 2 additions ----

export const DATA_VERSION = 2;

const DEFAULT_METHODS = ['Credit Card', 'Debit Card', 'Cash', 'Bank Transfer', 'Other'];
const list = (v) => (Array.isArray(v) ? v : []);

const twelve = (f) => Array.from({ length: 12 }, (_, i) => Number(f(i)) || 0);

// Monthly trackers: { id, name, months: [12 amounts] }, for costs that change month to month.
// Older data kept a single badminton list of twelve { month, cost } rows; that becomes a
// "Badminton" tracker (the same shape the other version of the app already uses).
function migrateTrackers(r) {
  let out = list(r.trackers).filter((t) => t && typeof t === 'object').map((t) => ({
    ...t, id: t.id || newId(), name: String(t.name || ''), months: twelve((i) => list(t.months)[i]),
  }));
  const old = list(r.badminton);
  if (old.some((b) => Number(b && b.cost)) && !out.some((t) => /badminton/i.test(t.name))) {
    out = [...out, { id: newId(), name: 'Badminton', months: twelve((i) => old[i] && old[i].cost) }];
  }
  return out;
}

// Brings any saved or restored data up to what the screens expect. It fills in whatever is
// missing regardless of the version number, because backups can come from other versions of
// the app (for example "version 3" ones with trackers instead of badminton). Unknown extra
// fields are kept as they are.
/** @param {any} data Anything saved, synced or restored. @returns {Data} */
export function migrate(data) {
  const d = JSON.parse(JSON.stringify(data || {}));
  d.transactions = list(d.transactions);
  d.budgets = list(d.budgets).map((b) => ({ rollover: false, type: 'Flexible', notes: '', ...b, monthly: Number(b.monthly) || 0 }));
  d.methods = list(d.methods).length ? d.methods : [...DEFAULT_METHODS];
  // Always rebuilt from the budget list, so the two cannot drift apart after a rename or a sync.
  d.categories = [...d.budgets.map((b) => b.category), INCOME];
  d.goals = list(d.goals).map((g) => ({ name: '', targetDate: '', ...g, id: g.id || newId(), target: Number(g.target) || 0, saved: Number(g.saved) || 0 }));
  d.settings = {
    expectedIncome: 0, warnThreshold: 0.9, theme: 'system', budgetAlerts: true, billReminders: true, remindDaysBefore: 2,
    ...(d.settings || {}),
  };
  const r = d.recurring && typeof d.recurring === 'object' ? d.recurring : {};
  const withDue = (x) => ({
    name: '', cost: 0, frequency: 'Monthly', dueDate: '', remind: false, category: '', paidThrough: '', autoLog: false, method: '', ...x,
  });
  // Every list item gets a stable id, so edits and deletes reach the right one even if the list
  // changes underneath (a sync from another device) between the tap and the save.
  const withId = (x) => ({ ...x, id: x.id || newId() });
  r.subscriptions = list(r.subscriptions).map(withDue).map(withId);
  r.bills = list(r.bills).map(withDue).map(withId);
  r.gifts = list(r.gifts).map(withId);
  r.trips = list(r.trips).map(withId);
  r.trackers = migrateTrackers(r);
  delete r.badminton;
  d.recurring = r;
  d.version = Math.max(Number(d.version) || 1, DATA_VERSION);
  for (const t of d.transactions) {
    // Ids double as cloud document names, so they must exist and contain no slashes.
    if (!t.id || String(t.id).includes('/')) t.id = newId();
    // Backups from other versions or edited by hand can hold amounts as text ("12.50"), which
    // would turn every total into NaN.
    if (typeof t.amount !== 'number' || !Number.isFinite(t.amount)) {
      const n = parseAmount(t.amount);
      t.amount = Number.isFinite(n) ? round2(n) : 0;
    }
    if (!isValidDate(t.date)) t.date = normalizeDate(t.date) || String(t.date || '');
    t.category = t.category == null ? '' : String(t.category);
    if (t.store == null) t.store = '';
    if (t.split === undefined) t.split = null;
    if (t.receipt === undefined) t.receipt = null;
  }
  return d;
}

const isImported = (t) => /\(imported\)$/.test(t.description || '');

export function txTitle(t) {
  return t.store || t.description || t.category;
}

// Stores you have used, most frequent first, with the last category and method used there.
export function storeIndex(transactions) {
  const map = new Map();
  const sorted = [...transactions].sort((a, b) => (a.date < b.date ? -1 : 1));
  for (const t of sorted) {
    const name = (t.store || '').trim();
    if (!name) continue;
    const key = name.toLowerCase();
    const cur = map.get(key) || { store: name, count: 0 };
    cur.count += 1;
    cur.category = t.category;
    cur.method = t.method;
    cur.lastDate = t.date;
    map.set(key, cur);
  }
  return [...map.values()].sort((a, b) => b.count - a.count || (a.lastDate < b.lastDate ? 1 : -1));
}

export function storeSuggestions(index, text, limit = 5) {
  const q = text.trim().toLowerCase();
  if (!q) return [];
  return index.filter((s) => s.store.toLowerCase().includes(q) && s.store.toLowerCase() !== q).slice(0, limit);
}

// Recent real purchases (not the imported monthly totals), one per store/category/amount.
export function recentTemplates(transactions, limit = 6) {
  const seen = new Set();
  const out = [];
  const sorted = [...transactions].filter((t) => !isImported(t) && t.category !== INCOME && t.amount > 0)
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  for (const t of sorted) {
    const key = `${txTitle(t)}|${t.category}|${t.amount}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(t);
    if (out.length >= limit) break;
  }
  return out;
}

export function splitShare(total, people) {
  return people > 0 ? round2(total / people) : round2(total);
}

/** @param {Data} data @param {number} year @param {number} month */
export function monthSummary(data, year, month) {
  const s = monthStart(year, month), e = monthEnd(year, month);
  const spend = data.transactions.filter((t) => t.category !== INCOME && inRange(t, s, e));
  const total = spend.reduce((a, t) => a + t.amount, 0);
  const byCat = new Map();
  for (const t of spend) byCat.set(t.category, (byCat.get(t.category) || 0) + t.amount);
  const top = [...byCat.entries()].sort((a, b) => b[1] - a[1])[0] || null;
  const real = spend.filter((t) => !isImported(t));
  const biggest = [...real].sort((a, b) => b.amount - a.amount)[0] || null;
  const pm = month === 1 ? { y: year - 1, m: 12 } : { y: year, m: month - 1 };
  const prev = spendTotal(data.transactions, pm.y, pm.m);
  return {
    total: round2(total),
    count: real.length,
    top: top ? { category: top[0], amount: round2(top[1]), share: total ? top[1] / total : 0 } : null,
    biggest,
    prev: round2(prev),
    change: prev === 0 ? null : (total - prev) / prev,
  };
}

// Spending and income for the n months ending at (year, month).
/** @param {Data} data @param {number} year @param {number} month @param {number} [n] */
export function trend(data, year, month, n = 6) {
  const out = [];
  let y = year, m = month;
  for (let i = 0; i < n; i++) {
    out.unshift({
      year: y, month: m, label: MONTHS_SHORT[m - 1],
      spending: round2(spendTotal(data.transactions, y, m)),
      income: round2(catTotal(data.transactions, INCOME, y, m)),
    });
    m -= 1;
    if (m < 1) { m = 12; y -= 1; }
  }
  return out;
}

/** @param {Data} data @param {number} year @param {number} month */
export function categoryBreakdown(data, year, month) {
  const s = monthStart(year, month), e = monthEnd(year, month);
  const map = new Map();
  for (const t of data.transactions) {
    if (t.category === INCOME || !inRange(t, s, e)) continue;
    map.set(t.category, (map.get(t.category) || 0) + t.amount);
  }
  const total = [...map.values()].reduce((a, v) => a + v, 0);
  return [...map.entries()].map(([category, amount]) => ({ category, amount: round2(amount), share: total ? amount / total : 0 }))
    .sort((a, b) => b.amount - a.amount);
}

// What a category looked like before and after a new transaction, for alerts.
/** @param {Data} before @param {Data} after @param {Transaction} tx @param {number} threshold */
export function budgetAlert(before, after, tx, threshold) {
  if (tx.category === INCOME) return null;
  const [y, m] = tx.date.split('-').map(Number);
  const b = before.budgets.find((x) => x.category === tx.category);
  if (!b) return null;
  // Only this one category is needed, not the whole dashboard.
  const was = categoryMonth(before, b, y, m);
  const now = categoryMonth(after, b, y, m);
  if (now.available <= 0) return null;
  if (now.actual > now.available && was.actual <= was.available) {
    return { level: 'over', title: `${tx.category} is over budget`, body: `${money(now.actual)} spent of ${money(now.available)} in ${MONTHS[m - 1]}.` };
  }
  if (now.actual >= threshold * now.available && was.actual < threshold * was.available && now.actual <= now.available) {
    return { level: 'near', title: `${tx.category} is at ${percent(now.actual / now.available)}`, body: `${money(now.available - now.actual)} left for ${MONTHS[m - 1]}.` };
  }
  return null;
}

// ---- Goals ----

export function monthsBetween(from, to) {
  const [y1, m1] = from.split('-').map(Number);
  const [y2, m2] = to.split('-').map(Number);
  return (y2 - y1) * 12 + (m2 - m1);
}

export function goalStatus(goal, today = todayString()) {
  const remaining = Math.max(0, goal.target - goal.saved);
  const pct = goal.target > 0 ? Math.min(1, goal.saved / goal.target) : 0;
  let perMonth = null, monthsLeft = null, overdue = false;
  if (goal.targetDate && isValidDate(goal.targetDate)) {
    monthsLeft = monthsBetween(today, goal.targetDate) + 1;
    if (goal.targetDate < today) { overdue = remaining > 0; monthsLeft = 0; }
    perMonth = remaining > 0 && monthsLeft > 0 ? remaining / monthsLeft : 0;
  }
  return { remaining: round2(remaining), pct, perMonth, monthsLeft, overdue, done: remaining === 0 && goal.target > 0 };
}

// ---- Reminders ----

function addMonths(dateStr, n) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const target = new Date(Date.UTC(y, m - 1 + n, 1));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  return `${target.getUTCFullYear()}-${pad(target.getUTCMonth() + 1)}-${pad(Math.min(d, last))}`;
}

// The next due date still to pay. paidThrough is the due date of the last payment logged, so a
// bill logged early (or on the day) moves on to its next due date instead of showing again.
/** @param {Bill} item @param {string} [today] @returns {string | null} */
export function nextDue(item, today = todayString()) {
  if (!item.dueDate || !isValidDate(item.dueDate)) return null;
  const step = item.frequency === 'Monthly' ? 1 : item.frequency === 'Annually' ? 12 : 0;
  const paid = isValidDate(item.paidThrough) ? item.paidThrough : '';
  let k = 0;
  let due = item.dueDate;
  while (step && (due < today || (paid && due <= paid)) && k < 600) { k += 1; due = addMonths(item.dueDate, step * k); }
  if (!step && paid && due <= paid) return null;
  return due;
}

// Sets paidThrough on one subscription or bill (by id), wherever it is.
/** @param {Recurring} recurring @param {string} id @param {string} paidThrough @returns {Recurring} */
export function setPaidThrough(recurring, id, paidThrough) {
  const set = (x) => (x.id === id ? { ...x, paidThrough } : x);
  return { ...recurring, subscriptions: recurring.subscriptions.map(set), bills: recurring.bills.map(set) };
}

// ---- Logging subscriptions and bills automatically ----

const stepOf = (item) => (item.frequency === 'Monthly' ? 1 : item.frequency === 'Annually' ? 12 : 0);

// What an item needs before it can log itself: a name, a due date and a budget category.
/** @param {Bill} item @returns {string | null} */
export function autoLogProblem(item) {
  if (!String(item.name || '').trim()) return 'Give it a name first.';
  if (!isValidDate(item.dueDate)) return 'Add a due date first.';
  if (!item.category) return 'Pick a budget category first.';
  return null;
}

// paidThrough to use when automatic logging starts (switched on, or the due date changed):
// the due date just before the next one, so nothing from the past is logged, and the next due
// date (today included) is.
/** @param {Bill} item @param {string} [today] @returns {string} */
export function autoLogStart(item, today = todayString()) {
  const next = nextDue({ ...item, paidThrough: '' }, today);
  const step = stepOf(item);
  const before = next && step && next > item.dueDate && addMonths(next, -step) >= item.dueDate ? addMonths(next, -step) : '';
  // A payment already logged by hand is not logged again.
  const paid = isValidDate(item.paidThrough) ? item.paidThrough : '';
  return paid > before ? paid : before;
}

// The cloud document name of an automatic payment. The same on every device, so two devices
// logging the same payment save one transaction, not two.
export const autoTxId = (itemId, due) => `auto-${itemId}-${due}`;

const MAX_CATCH_UP = 24; // payments per item in one go, if the app has not been opened for a long time

// Every payment that has come due (on or before today) for items set to log automatically and
// is not logged yet. Returns the transactions to add (oldest first) and the recurring lists with
// paidThrough moved on. A payment already in the list (synced from another device, or deleted
// and then restored) is not added twice.
/** @param {Data} data @param {string} [today] @returns {{ transactions: Transaction[], recurring: Recurring }} */
export function autoLogDue(data, today = todayString()) {
  const have = new Set(data.transactions.map((t) => t.id));
  /** @type {Transaction[]} */
  const added = [];
  const logItem = (/** @type {Bill} */ item) => {
    if (!item.autoLog || autoLogProblem(item)) return item;
    const step = stepOf(item);
    const paid = isValidDate(item.paidThrough) ? item.paidThrough : '';
    let last = paid;
    for (let k = 0, n = 0; n < MAX_CATCH_UP; k += 1) {
      const due = step ? addMonths(item.dueDate, step * k) : item.dueDate;
      if (due > today) break;
      if (!paid || due > paid) {
        const id = autoTxId(item.id, due);
        if (!have.has(id)) {
          added.push({
            id, date: due, store: item.name.trim(), description: '', category: item.category, amount: round2(Number(item.cost) || 0),
            method: item.method || '', notes: 'Logged automatically', split: null, receipt: null, auto: item.id,
          });
          have.add(id);
        }
        last = due;
        n += 1;
      }
      if (!step) break;
    }
    return last === paid ? item : { ...item, paidThrough: last };
  };
  const r = data.recurring;
  const subscriptions = r.subscriptions.map(logItem);
  const bills = r.bills.map(logItem);
  const changed = subscriptions.some((x, i) => x !== r.subscriptions[i]) || bills.some((x, i) => x !== r.bills[i]);
  return {
    transactions: added.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)),
    recurring: changed ? { ...r, subscriptions, bills } : r,
  };
}

// Reminder dates (local 9am, N days before each due date) for the next 60 days.
/** @param {Recurring} recurring @param {number} daysBefore @param {string} [today] @param {number} [horizonDays] */
export function upcomingReminders(recurring, daysBefore, today = todayString(), horizonDays = 60) {
  const out = [];
  const limit = shiftDate(today, horizonDays);
  for (const item of [...recurring.subscriptions, ...recurring.bills]) {
    if (!item.remind || !item.name) continue;
    const step = item.frequency === 'Monthly' ? 1 : item.frequency === 'Annually' ? 12 : 0;
    let due = nextDue(item, today);
    let k = 0;
    while (due && due <= limit && k < 6) {
      const remindOn = shiftDate(due, -daysBefore);
      if (remindOn >= today) out.push({ name: item.name, cost: item.cost, due, remindOn });
      if (!step) break;
      k += 1;
      due = addMonths(due, step);
    }
  }
  return out.sort((a, b) => (a.remindOn < b.remindOn ? -1 : 1));
}

/** @param {Recurring} recurring @param {string} [today] @param {number} [limit] */
export function upcomingBills(recurring, today = todayString(), limit = 5) {
  return [...recurring.subscriptions, ...recurring.bills]
    .filter((i) => i.name && i.dueDate)
    .map((i) => ({ id: i.id, name: i.name, cost: i.cost, category: i.category || '', autoLog: !!i.autoLog && !autoLogProblem(i), due: nextDue(i, today) }))
    .filter((i) => i.due)
    .sort((a, b) => (String(a.due) < String(b.due) ? -1 : 1))
    .slice(0, limit);
}

// ---- Friendly dates ----

const DAYS_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const utc = (s) => { const [y, m, d] = s.split('-').map(Number); return Date.UTC(y, m - 1, d); };

export function daysBetween(from, to) {
  return Math.round((utc(to) - utc(from)) / 86400000);
}

// 'Today', 'Yesterday', 'Tue 10 Nov', and 'Tue 10 Nov 2025' for other years.
export function dayLabel(date, today = todayString()) {
  if (!isValidDate(date)) return date || '';
  const n = daysBetween(today, date);
  if (n === 0) return 'Today';
  if (n === -1) return 'Yesterday';
  if (n === 1) return 'Tomorrow';
  const [y, m, d] = date.split('-').map(Number);
  const weekday = DAYS_SHORT[new Date(utc(date)).getUTCDay()];
  return `${weekday} ${d} ${MONTHS_SHORT[m - 1]}${date.slice(0, 4) === today.slice(0, 4) ? '' : ` ${y}`}`;
}

// 'Tue 10 Nov', without words like 'Tomorrow' that depend on when it is read (notifications).
export function dateLabel(date) {
  if (!isValidDate(date)) return date || '';
  const [, m, d] = date.split('-').map(Number);
  return `${DAYS_SHORT[new Date(utc(date)).getUTCDay()]} ${d} ${MONTHS_SHORT[m - 1]}`;
}

// For bills: 'Today', 'Tomorrow', 'in 5 days', then the date itself further out.
export function dueLabel(due, today = todayString()) {
  if (!isValidDate(due)) return due || '';
  const n = daysBetween(today, due);
  return n > 1 && n <= 14 ? `in ${n} days` : dayLabel(due, today);
}

// ---- Activity list ----

// Newest first. Typing in the search box looks through every month; without search text the
// list is the chosen month. Category and method filters apply either way.
/**
 * @param {Transaction[]} transactions
 * @param {{ year: number, month: number, q?: string, category?: string, method?: string }} opts
 * @returns {Transaction[]}
 */
export function findTransactions(transactions, { year, month, q = '', category = 'All', method = 'All' }) {
  const needle = q.trim().toLowerCase().replace(/^\$/, '');
  const s = monthStart(year, month), e = monthEnd(year, month);
  const text = (t) => `${t.store || ''} ${t.description || ''} ${t.category || ''} ${t.notes || ''} ${Number(t.amount).toFixed(2)}`.toLowerCase();
  return transactions
    .map((t, i) => /** @type {[Transaction, number]} */ ([t, i]))
    .filter(([t]) => (needle ? text(t).includes(needle) : inRange(t, s, e)))
    .filter(([t]) => category === 'All' || t.category === category)
    .filter(([t]) => method === 'All' || t.method === method)
    // Same day: the one added last comes first.
    .sort((a, b) => (a[0].date < b[0].date ? 1 : a[0].date > b[0].date ? -1 : b[1] - a[1]))
    .map(([t]) => t);
}

// Groups an already sorted list by day, with each day's spending and income.
/** @param {Transaction[]} list */
export function groupByDay(list) {
  const groups = [];
  for (const t of list) {
    let g = groups[groups.length - 1];
    if (!g || g.date !== t.date) { g = { date: t.date, items: [], spent: 0, income: 0 }; groups.push(g); }
    g.items.push(t);
    if (t.category === INCOME) g.income = round2(g.income + t.amount); else g.spent = round2(g.spent + t.amount);
  }
  return groups;
}

// The payment method used most recently, so the Add screen starts on the card you actually use.
export function lastMethod(transactions, fallback = '') {
  let best = null;
  for (const t of transactions) if (t.method && (!best || t.date >= best.date)) best = t;
  return best ? best.method : fallback;
}

// ---- Categories ----

export const FALLBACK_CATEGORY = 'Uncategorised';
const sameName = (a, b) => String(a).trim().toLowerCase() === String(b).trim().toLowerCase();
const newBudget = (category) => ({ category, monthly: 0, type: 'Flexible', notes: '', rollover: false });
const withCategories = (d) => ({ ...d, categories: [...d.budgets.map((b) => b.category), INCOME] });

export function categoryCount(data, name) {
  return data.transactions.reduce((a, t) => a + (t.category === name ? 1 : 0), 0);
}

// Why a name cannot be used, or null when it is fine. renaming: the category being renamed.
export function categoryProblem(data, name, renaming = null) {
  const n = String(name || '').trim();
  if (!n) return 'Give the category a name.';
  if (n.length > 30) return 'Keep the name to 30 characters or fewer.';
  if (sameName(n, INCOME)) return 'Income is built in already.';
  if (data.budgets.some((b) => sameName(b.category, n) && b.category !== renaming)) return `There is already a category called ${n}.`;
  return null;
}

/** @param {Data} data @param {string} name @returns {Data} */
export function addCategory(data, name) {
  return withCategories({ ...data, budgets: [...data.budgets, newBudget(name.trim())] });
}

// Renames it everywhere: the budget, every transaction, and subscriptions or bills that use it.
/** @param {Data} data @param {string} from @param {string} to @returns {Data} */
export function renameCategory(data, from, to) {
  const name = to.trim();
  if (name === from) return data;
  const swap = (x) => (x.category === from ? { ...x, category: name } : x);
  return withCategories({
    ...data,
    budgets: data.budgets.map(swap),
    transactions: data.transactions.map(swap),
    recurring: { ...data.recurring, subscriptions: data.recurring.subscriptions.map(swap), bills: data.recurring.bills.map(swap) },
  });
}

// Why a category cannot be removed, or null when it can.
export function removeCategoryProblem(data, name) {
  const n = categoryCount(data, name);
  if (name === FALLBACK_CATEGORY && n > 0) return `${FALLBACK_CATEGORY} holds ${n} transaction${n === 1 ? '' : 's'}. Move them to another category first.`;
  return null;
}

// Its transactions are kept and move to Uncategorised (added if it is not there).
/** @param {Data} data @param {string} name @returns {Data} */
export function removeCategory(data, name) {
  const used = categoryCount(data, name) > 0;
  let budgets = data.budgets.filter((b) => b.category !== name);
  if (used && !budgets.some((b) => b.category === FALLBACK_CATEGORY)) budgets = [...budgets, newBudget(FALLBACK_CATEGORY)];
  const move = (x) => (x.category === name ? { ...x, category: FALLBACK_CATEGORY } : x);
  const clear = (x) => (x.category === name ? { ...x, category: '' } : x);
  return withCategories({
    ...data,
    budgets,
    transactions: data.transactions.map(move),
    recurring: { ...data.recurring, subscriptions: data.recurring.subscriptions.map(clear), bills: data.recurring.bills.map(clear) },
  });
}
