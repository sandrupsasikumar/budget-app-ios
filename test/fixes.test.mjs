// Run: npm test. Covers the review fixes: sync safety, data repair, CSV import, refunds, paid
// bills, trackers and the per-month totals cache.
import * as L from '../src/logic.js';
import * as S from '../src/sync.js';
import assert from 'assert/strict';

const tx = (id, date, category, amount, extra = {}) => ({ id, date, category, amount, description: '', method: 'Cash', notes: '', store: '', split: null, receipt: null, ...extra });
const base = (txs, extra = {}) => L.migrate({ budgets: [{ category: 'Groceries', monthly: 100 }, { category: 'Fuel', monthly: 50 }], transactions: txs, ...extra });

// ---- 1. Sync: an offline snapshot from an empty phone cache must not wipe synced data ----
{
  const synced = S.splitData(base([tx('a', '2026-12-01', 'Groceries', 10), tx('b', '2026-12-02', 'Groceries', 20)]));
  // The phone also has c, which was uploading when the app was closed.
  const local = S.splitData(base([tx('a', '2026-12-01', 'Groceries', 10), tx('b', '2026-12-02', 'Groceries', 20), tx('c', '2026-12-03', 'Fuel', 5)]));
  const emptyCache = { meta: {}, tx: {} };
  const args = { local, base: synced, remote: emptyCache, which: 'tx', fromCache: { meta: true, tx: true } };
  assert.equal(S.remoteUpdate({ ...args, trustCache: false }), null, 'phone: cached snapshot ignored');
  assert.equal(S.remoteUpdate({ ...args, trustCache: true }), null, 'browser: empty cached snapshot ignored while base has data');
  // A real (server) snapshot is merged as before.
  const server = { meta: synced.meta, tx: { ...synced.tx, d: tx('d', '2026-12-04', 'Fuel', 7) } };
  const step = S.remoteUpdate({ ...args, remote: server, fromCache: { meta: false, tx: false }, trustCache: false });
  assert.deepEqual(Object.keys(step.next.tx).sort(), ['a', 'b', 'c', 'd'], 'server copy merged, local edit kept');
  // A non-empty cached snapshot in the browser is still used (offline start-up there is real data).
  const cached = S.remoteUpdate({ ...args, remote: server, fromCache: { meta: true, tx: true }, trustCache: true });
  assert.ok(cached && cached.next.tx.d);
  // First sync still waits for the server.
  assert.equal(S.remoteUpdate({ ...args, base: null, remote: server, trustCache: true }), null);
}

// confirmedBase: unconfirmed uploads are kept off disk, so a restart sends them again.
{
  const before = S.splitData(base([tx('a', '2026-12-01', 'Groceries', 10)]));
  const after = S.splitData(base([tx('a', '2026-12-01', 'Groceries', 10), tx('c', '2026-12-03', 'Fuel', 5)]));
  const changes = S.diff(before, after);
  const onDisk = S.confirmedBase(after, [{ before, changes }]);
  assert.equal(onDisk.tx.c, undefined, 'unconfirmed upload not on disk');
  assert.deepEqual(S.diff(onDisk, after).upserts.map((t) => t.id), ['c'], 'next launch uploads it again');
  assert.deepEqual(S.confirmedBase(after, []), after);
  // Two writes in flight: both undone.
  const third = S.splitData(base([tx('a', '2026-12-01', 'Groceries', 99), tx('c', '2026-12-03', 'Fuel', 5)]));
  const w2 = { before: after, changes: S.diff(after, third) };
  assert.deepEqual(S.confirmedBase(third, [{ before, changes }, w2]), before);
}

// ---- 10. First sign in can combine this device's data with the account's ----
{
  const phone = S.splitData(base([tx('p1', '2026-12-01', 'Pets', 30)], {
    budgets: [{ category: 'Groceries', monthly: 0 }, { category: 'Pets', monthly: 0 }, { category: 'Unused', monthly: 0 }],
    goals: [{ id: 'g1', name: 'Phone goal', target: 100 }],
    recurring: { trackers: [{ name: 'Badminton', months: [1] }] },
  }));
  const cloud = S.splitData(base([tx('c1', '2026-12-02', 'Groceries', 40)], {
    goals: [{ id: 'g2', name: 'Cloud goal', target: 100 }],
    recurring: { trackers: [{ name: 'badminton', months: [2] }] },
  }));
  assert.equal(S.firstSync(phone, cloud).next, cloud, 'replace is still the default');
  const { next, base: b } = S.firstSync(phone, cloud, true);
  assert.equal(b, cloud, 'base is the cloud, so phone items upload');
  assert.deepEqual(Object.keys(next.tx).sort(), ['c1', 'p1']);
  const cats = next.meta.budgets.map((x) => x.category);
  assert.ok(cats.includes('Pets') && !cats.includes('Unused'), 'only categories that hold something come along');
  assert.deepEqual(next.meta.goals.map((g) => g.id), ['g2', 'g1']);
  assert.equal(next.meta.recurring.trackers.length, 1, 'same-named trackers are not doubled');
}

// ---- 2. Restored data with amounts as text and odd dates ----
{
  const d = L.migrate({
    budgets: [{ category: 'Groceries', monthly: '100' }],
    transactions: [
      { id: 'a', date: '2026-12-01', category: 'Groceries', amount: '12.50' },
      { id: 'b', date: '02/12/2026', category: 'Groceries', amount: 10 },
      { id: 'c', date: '2026-12-03T10:00:00Z', category: 'Groceries', amount: 'junk' },
      { id: 'd', date: 'whenever', category: 'Groceries', amount: 1 },
    ],
  });
  assert.equal(d.transactions[0].amount, 12.5);
  assert.equal(d.transactions[1].date, '2026-12-02', 'day first');
  assert.equal(d.transactions[2].date, '2026-12-03');
  assert.equal(d.transactions[2].amount, 0, 'unreadable amount becomes 0 (shown as needing an amount)');
  assert.equal(d.transactions[3].date, 'whenever', 'unreadable date kept for the restore step to report');
  assert.equal(L.dashboard(d, 2026, 12, '2026-12-10').rows[0].actual, 22.5);
  assert.doesNotThrow(() => L.transactionsToCsv(d.transactions));
}

// ---- 11. Amount parsing ----
assert.equal(L.parseAmount('1,234.50'), 1234.5);
assert.equal(L.parseAmount('$12'), 12);
assert.equal(L.parseAmount(' .5 '), 0.5);
assert.equal(L.parseAmount('(5.00)'), -5);
assert.ok(Number.isNaN(L.parseAmount('12abc')));
assert.ok(Number.isNaN(L.parseAmount('')));
assert.ok(Number.isNaN(L.parseAmount('1.2.3')));

// Dates
assert.equal(L.normalizeDate('19/12/2026'), '2026-12-19');
assert.equal(L.normalizeDate('12/19/2026'), '2026-12-19', 'month first when day first is impossible');
assert.equal(L.normalizeDate('5/1/26'), '2026-01-05');
assert.equal(L.normalizeDate('2026/1/5'), '2026-01-05');
assert.equal(L.normalizeDate('31/02/2026'), null);
assert.equal(L.normalizeDate(''), null);
assert.equal(L.dateLabel('2026-12-21'), 'Mon 21 Dec');

// ---- 5. CSV import ----
{
  const cats = ['Groceries', 'Income'];
  const bank = 'Date,Description,Category,Amount\n19/12/2026,Coles,groceries,-50.00\n18/12/2026,Cafe,Coffee,-4.50\n17/12/2026,Refund,Groceries,10.00\n16/12/2026,Pay,Income,2000\nbad,row,Groceries,1\n';
  const r = L.csvToTransactions(bank, cats);
  assert.equal(r.skipped, 1);
  assert.equal(r.uncategorised, 1);
  const [coles, cafe, refund, pay] = r.transactions;
  assert.deepEqual([coles.date, coles.category, coles.amount], ['2026-12-19', 'Groceries', 50], 'bank negatives read as spending');
  assert.equal(cafe.category, L.FALLBACK_CATEGORY);
  assert.match(cafe.notes, /Category in file: Coffee/);
  assert.equal(refund.amount, -10, 'positive spending row in a bank file is a refund');
  assert.equal(pay.amount, 2000);
  // The app's own export: positive spending, negative refunds, kept as they are.
  const own = L.transactionsToCsv([tx('a', '2026-12-01', 'Groceries', 30), tx('b', '2026-12-02', 'Groceries', -5)]);
  assert.deepEqual(L.csvToTransactions(own, cats).transactions.map((t) => t.amount), [30, -5]);
}

// ---- 9. Refunds take money off a category ----
{
  const d = base([tx('a', '2026-12-01', 'Groceries', 60), tx('b', '2026-12-02', 'Groceries', -15)]);
  const row = L.dashboard(d, 2026, 12, '2026-12-10').rows.find((x) => x.category === 'Groceries');
  assert.equal(row.actual, 45);
  assert.equal(row.remaining, 55);
  assert.equal(L.recentTemplates(d.transactions).length, 1, 'refunds are not offered as quick add');
}

// ---- 8. Paid bills move on to their next due date ----
{
  const bill = { id: 'n', name: 'Netflix', cost: 20, frequency: 'Monthly', dueDate: '2026-10-21', paidThrough: '' };
  assert.equal(L.nextDue(bill, '2026-12-19'), '2026-12-21');
  const paid = { ...bill, paidThrough: '2026-12-21' };
  assert.equal(L.nextDue(paid, '2026-12-19'), '2027-01-21', 'logged early, so the next one shows');
  assert.equal(L.nextDue(paid, '2026-12-21'), '2027-01-21', 'logged on the day');
  assert.equal(L.nextDue({ ...bill, frequency: 'Once', dueDate: '2026-12-21', paidThrough: '2026-12-21' }, '2026-12-19'), null);
  const rec = L.migrate({ recurring: { subscriptions: [bill] } }).recurring;
  const after = L.setPaidThrough(rec, 'n', '2026-12-21');
  assert.equal(after.subscriptions[0].paidThrough, '2026-12-21');
  assert.equal(L.upcomingBills(after, '2026-12-19')[0].due, '2027-01-21');
  assert.ok(L.upcomingReminders({ ...after, bills: [] }, 2, '2026-12-19').every((x) => x.due !== '2026-12-21'), 'no reminder for a paid one');
}

// ---- 3 / 15. Ids on every list item, trackers from old badminton data ----
{
  const months = Array.from({ length: 12 }, (_, i) => ({ month: i + 1, cost: i === 0 ? 12 : 0 }));
  const d = L.migrate({ recurring: { badminton: months, gifts: [{ group: 'Mum', item: 'Card', cost: 5, people: 1 }], trips: [{ group: 'Bali', cost: 100, people: 2 }] } });
  assert.ok(d.recurring.gifts[0].id && d.recurring.trips[0].id);
  assert.equal(d.recurring.badminton, undefined);
  assert.deepEqual(d.recurring.trackers.map((t) => [t.name, t.months[0]]), [['Badminton', 12]]);
  assert.deepEqual(L.migrate(d), d, 'stable');
  const plan = L.planSummary(d.recurring);
  assert.equal(plan.lines.find((l) => l.label === 'Badminton').perYear, 12);
  // Never used (all zero): no tracker is made.
  const zero = L.migrate({ recurring: { badminton: months.map((m) => ({ ...m, cost: 0 })) } });
  assert.deepEqual(zero.recurring.trackers, []);
}

// ---- 13. The month index gives the same answers as adding up directly ----
{
  const txs = [];
  const catsUsed = ['Groceries', 'Fuel', 'Income', 'Old category'];
  for (let i = 0; i < 400; i++) {
    const m = (i % 14) + 1;
    const y = m > 12 ? 2027 : 2026;
    txs.push(tx(`t${i}`, `${y}-${String(m > 12 ? m - 12 : m).padStart(2, '0')}-${String((i % 28) + 1).padStart(2, '0')}`, catsUsed[i % 4], Math.round(((i * 37) % 500) * 1.13) / 100));
  }
  const d = base(txs);
  d.budgets[0].rollover = true;
  const naive = (cat, s, e) => txs.filter((t) => (cat === '*' || t.category === cat) && t.date >= s && t.date <= e).reduce((a, t) => a + t.amount, 0);
  for (const m of [1, 6, 12]) {
    const dash = L.dashboard(d, 2026, m, '2026-06-15');
    const s = L.monthStart(2026, m), e = L.monthEnd(2026, m);
    assert.equal(L.round2(dash.income), L.round2(naive('Income', s, e)));
    for (const r of dash.rows) {
      assert.equal(r.actual, L.round2(naive(r.category, s, e)), `${r.category} ${m}`);
      assert.equal(r.ytdActual, L.round2(naive(r.category, '2026-01-01', e)));
    }
    assert.equal(dash.unmatched, L.round2(naive('Old category', s, e)));
  }
  const yr = L.yearTable(d, 2026);
  assert.equal(yr.months[2].spending, L.round2(naive('*', '2026-03-01', '2026-03-31') - naive('Income', '2026-03-01', '2026-03-31')));
  // A changed list gets fresh totals.
  const more = { ...d, transactions: [...d.transactions, tx('x', '2026-01-05', 'Fuel', 1000)] };
  assert.equal(L.dashboard(more, 2026, 1).rows[1].actual, L.dashboard(d, 2026, 1).rows[1].actual + 1000);
}

console.log('fix tests passed');
