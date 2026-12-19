// Run: npm test. Subscriptions and bills that log themselves on their due date.
import * as L from '../src/logic.js';
import assert from 'assert/strict';

const sub = (extra = {}) => ({
  id: 'nf', name: 'Netflix', cost: 22.99, frequency: 'Monthly', dueDate: '2026-10-01', category: 'Entertainment',
  method: 'Credit Card', autoLog: true, paidThrough: '', remind: false, ...extra,
});
const data = (subs, txs = []) => L.migrate({ budgets: [{ category: 'Entertainment', monthly: 50 }], transactions: txs, recurring: { subscriptions: subs } });

// Needs a name, due date and category.
assert.equal(L.autoLogProblem(sub()), null);
assert.match(L.autoLogProblem(sub({ dueDate: '' })), /due date/);
assert.match(L.autoLogProblem(sub({ category: '' })), /category/);
assert.match(L.autoLogProblem(sub({ name: ' ' })), /name/);

// Switching it on starts from the next due date: nothing from the past is logged.
assert.equal(L.autoLogStart(sub(), '2026-12-19'), '2026-12-01', 'Oct, Nov and Dec are behind; Jan 1 is next');
assert.equal(L.autoLogStart(sub(), '2026-12-01'), '2026-11-01', 'due today: today is logged');
assert.equal(L.autoLogStart(sub({ dueDate: '2027-02-10' }), '2026-12-19'), '', 'first charge still ahead');
assert.equal(L.autoLogStart(sub({ paidThrough: '2027-01-01' }), '2026-12-19'), '2027-01-01', 'logged by hand already');
assert.equal(L.autoLogStart(sub({ frequency: 'Annually', dueDate: '2025-03-05' }), '2026-12-19'), '2026-03-05');

// Nothing is due yet right after switching on.
{
  const s = sub({ paidThrough: L.autoLogStart(sub(), '2026-12-19') });
  const r = L.autoLogDue(data([s]), '2026-12-19');
  assert.equal(r.transactions.length, 0);
  // On the next due date it is logged, dated that day, in its category, with its method.
  const jan = L.autoLogDue(data([s]), '2027-01-01');
  assert.equal(jan.transactions.length, 1);
  const t = jan.transactions[0];
  assert.deepEqual([t.id, t.date, t.store, t.category, t.amount, t.method, t.auto], ['auto-nf-2027-01-01', '2027-01-01', 'Netflix', 'Entertainment', 22.99, 'Credit Card', 'nf']);
  assert.equal(jan.recurring.subscriptions[0].paidThrough, '2027-01-01');
  // Opened late: every missed month is caught up, each on its own due date.
  const late = L.autoLogDue(data([s]), '2027-03-15');
  assert.deepEqual(late.transactions.map((x) => x.date), ['2027-01-01', '2027-02-01', '2027-03-01']);
  assert.equal(late.recurring.subscriptions[0].paidThrough, '2027-03-01');
  // Running again does nothing.
  const after = { ...data([s]), transactions: late.transactions, recurring: late.recurring };
  const again = L.autoLogDue(after, '2027-03-15');
  assert.equal(again.transactions.length, 0);
  assert.equal(again.recurring, after.recurring, 'unchanged lists are the same object (no save, no sync)');
  // Deleting a logged one does not bring it back: it is marked paid.
  const deleted = { ...after, transactions: late.transactions.slice(1) };
  assert.equal(L.autoLogDue(deleted, '2027-03-20').transactions.length, 0);
}

// Already synced from another device: not added twice, but still marked paid.
{
  const s = sub({ paidThrough: '2026-12-01' });
  const fromOther = { id: 'auto-nf-2027-01-01', date: '2027-01-01', category: 'Entertainment', amount: 22.99 };
  const r = L.autoLogDue(data([s], [fromOther]), '2027-01-05');
  assert.equal(r.transactions.length, 0);
  assert.equal(r.recurring.subscriptions[0].paidThrough, '2027-01-01');
}

// Switched off, or missing a category: left alone.
assert.equal(L.autoLogDue(data([sub({ autoLog: false })]), '2027-01-05').transactions.length, 0);
assert.equal(L.autoLogDue(data([sub({ category: '' })]), '2027-01-05').transactions.length, 0);

// Long gaps are capped.
assert.equal(L.autoLogDue(data([sub({ dueDate: '2020-01-01' })]), '2026-12-19').transactions.length, 24);

// Annual bills too, and month ends are kept sensible (31st -> 28th in February).
{
  const d = L.migrate({ recurring: { bills: [sub({ id: 'ins', name: 'Insurance', frequency: 'Annually', dueDate: '2026-06-30', paidThrough: '2026-06-30' })] } });
  d.budgets = [{ category: 'Entertainment', monthly: 0, type: 'Flexible', notes: '', rollover: false }];
  assert.deepEqual(L.autoLogDue(d, '2027-07-01').transactions.map((x) => x.date), ['2027-06-30']);
  const end = L.autoLogDue(data([sub({ dueDate: '2027-01-31', paidThrough: '2027-01-31' })]), '2027-03-01');
  assert.deepEqual(end.transactions.map((x) => x.date), ['2027-02-28']);
}

// Coming up says which ones log themselves.
{
  const d = data([sub({ paidThrough: '2026-12-01' }), sub({ id: 'sp', name: 'Spotify', autoLog: false })]);
  const list = L.upcomingBills(d.recurring, '2026-12-19');
  assert.equal(list.find((x) => x.id === 'nf').autoLog, true);
  assert.equal(list.find((x) => x.id === 'sp').autoLog, false);
}

// Old data gains the new fields without changing anything else.
{
  const d = L.migrate({ recurring: { subscriptions: [{ id: 'a', name: 'Old', cost: 5 }] } });
  assert.equal(d.recurring.subscriptions[0].autoLog, false);
  assert.equal(d.recurring.subscriptions[0].method, '');
}

console.log('auto log tests passed');
