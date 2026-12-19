// @ts-check
// How app data maps onto Firestore, and how cloud changes merge with edits made on the phone.
// Pure functions, so they are tested without Firebase (test/sync.test.mjs).
//
// Cloud layout:
//   users/{uid}                     everything except transactions ("meta")
//   users/{uid}/transactions/{id}   one document per transaction
//
// A "state" here is { meta: {...}, tx: { [id]: transaction } }.
// "base" is the last state known to be in the cloud. Comparing the phone's data with base
// tells us what was edited locally and still needs uploading.

/**
 * @typedef {{ meta: Record<string, any>, tx: Record<string, any> }} State
 * @typedef {{ meta: Record<string, any> | null, upserts: any[], deletes: string[], empty: boolean }} Changes
 */

export const EMPTY = Object.freeze({ meta: {}, tx: {} });

export function deepEqual(a, b) {
  if (a === b) return true;
  if (a == null || b == null || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) return a.length === b.length && a.every((v, i) => deepEqual(v, b[i]));
  const ka = Object.keys(a).filter((k) => a[k] !== undefined);
  const kb = Object.keys(b).filter((k) => b[k] !== undefined);
  return ka.length === kb.length && ka.every((k) => deepEqual(a[k], b[k]));
}

// Firestore rejects undefined values, so round trip through JSON to drop them.
const clean = (v) => JSON.parse(JSON.stringify(v));

export function splitData(data) {
  const { transactions, ...meta } = clean(data);
  const tx = {};
  for (const t of transactions) tx[t.id] = t;
  return { meta, tx };
}

export function joinData(state) {
  return { ...state.meta, transactions: Object.values(state.tx) };
}

function hasData(state) {
  return Object.keys(state.meta).length > 0 || Object.keys(state.tx).length > 0;
}

// What to write so the cloud (base) matches the phone (local).
/** @param {State} base @param {State} local @returns {Changes} */
export function diff(base, local) {
  const upserts = [];
  const deletes = [];
  for (const [id, t] of Object.entries(local.tx)) if (!deepEqual(base.tx[id], t)) upserts.push(t);
  for (const id of Object.keys(base.tx)) if (!(id in local.tx)) deletes.push(id);
  const meta = deepEqual(base.meta, local.meta) ? null : local.meta;
  return { meta, upserts, deletes, empty: !meta && upserts.length === 0 && deletes.length === 0 };
}

// Three way merge: anything edited on the phone since base wins, everything else takes the cloud copy.
// Meta merges per top level key (budgets, settings, goals, ...), transactions per id.
function mergeMaps(local, base, remote) {
  const out = {};
  const keys = new Set([...Object.keys(local), ...Object.keys(base), ...Object.keys(remote)]);
  for (const k of keys) {
    const v = deepEqual(local[k], base[k]) ? remote[k] : local[k];
    if (v !== undefined) out[k] = v;
  }
  return out;
}

/** @param {State} local @param {State} base @param {State} remote @returns {State} */
export function merge(local, base, remote) {
  return { meta: mergeMaps(local.meta, base.meta, remote.meta), tx: mergeMaps(local.tx, base.tx, remote.tx) };
}

// First sync on this phone for an account (no base yet). An empty account gets this phone's data
// uploaded. An account that already has data wins, unless combine is set: then this phone's
// transactions, goals, plans and the categories they use are added to the account's copy.
/** @param {State} local @param {State} remote @param {boolean} [combine] @returns {{ next: State, base: State }} */
export function firstSync(local, remote, combine = false) {
  if (!hasData(remote)) return { next: local, base: EMPTY };
  if (!combine || Object.keys(local.tx).length + Object.keys(local.meta).length === 0) return { next: remote, base: remote };
  return { next: combineStates(local, remote), base: remote };
}

// Items of b not already in a (matched by key), added after a's.
function union(a, b, key) {
  const list = Array.isArray(a) ? a : [];
  const seen = new Set(list.map(key));
  return [...list, ...(Array.isArray(b) ? b : []).filter((x) => x && !seen.has(key(x)))];
}

function combineStates(local, remote) {
  const lm = local.meta, rm = remote.meta;
  const tx = { ...local.tx, ...remote.tx };
  // Local categories come along only when they hold something, so a fresh phone's starter
  // categories do not undo renames made in the account.
  const used = new Set(Object.values(local.tx).map((t) => t.category));
  const localBudgets = (Array.isArray(lm.budgets) ? lm.budgets : []).filter((b) => used.has(b.category) || Number(b.monthly) > 0);
  const lr = lm.recurring || {}, rr = rm.recurring || {};
  const byId = (x) => x.id;
  const recurring = {
    ...rr,
    subscriptions: union(rr.subscriptions, lr.subscriptions, byId),
    bills: union(rr.bills, lr.bills, byId),
    gifts: union(rr.gifts, lr.gifts, byId),
    trips: union(rr.trips, lr.trips, byId),
    // Each device may have made its own "Badminton" tracker, so match those by name.
    trackers: union(rr.trackers, lr.trackers, (x) => String(x.name || '').toLowerCase()),
  };
  return {
    meta: { ...rm, budgets: union(rm.budgets, localBudgets, (b) => b.category), goals: union(rm.goals, lm.goals, byId), recurring },
    tx,
  };
}

const isEmptySide = (remote, which) => (which === 'meta' ? Object.keys(remote.meta).length === 0 : Object.keys(remote.tx).length === 0);

// What to do with a cloud snapshot. Returns null to ignore it, or { next, base }: the new phone
// data and the new base.
//   which:      'meta' or 'tx', the side that just changed in the cloud
//   fromCache:  { meta, tx } whether each side came from the offline cache, not the server
//   trustCache: true where the offline cache is kept between launches (the browser). On a phone it
//               only lives in memory and starts empty on every launch.
//   combine:    for the first sync, see firstSync
/**
 * @param {{ local: State, base: State | null, remote: State, which: 'meta' | 'tx',
 *   fromCache: { meta: boolean, tx: boolean }, trustCache: boolean, combine?: boolean }} args
 * @returns {{ next: State, base: State } | null}
 */
export function remoteUpdate({ local, base, remote, which, fromCache, trustCache, combine = false }) {
  if (!base) {
    // Wait for the server's answer. An empty offline cache would otherwise look like an empty
    // account and get this phone's data.
    if (fromCache.meta || fromCache.tx) return null;
    return firstSync(local, remote, combine);
  }
  // A cached snapshot that cannot be trusted says nothing about the cloud. Merging it would treat
  // everything already synced as deleted elsewhere and remove it from the phone.
  if (fromCache[which] && (!trustCache || (isEmptySide(remote, which) && !isEmptySide(base, which)))) return null;
  // The two listeners report separately, so only merge the side that changed. Otherwise a fresh
  // settings update next to a not yet updated transaction list would briefly undo a transaction
  // that was just added.
  const updated = which === 'meta' ? { meta: remote.meta, tx: base.tx } : { meta: base.meta, tx: remote.tx };
  return { next: merge(local, base, updated), base: updated };
}

// The base to keep on disk: base with every upload the cloud has not confirmed yet put back to
// what the cloud held before it. If the app is closed before an upload lands (a phone keeps
// unsent uploads only in memory), the next launch then sees those changes as still to send.
// inflight: [{ before, changes }], oldest first.
/** @param {State} base @param {{ before: State, changes: Changes }[]} inflight @returns {State} */
export function confirmedBase(base, inflight) {
  let out = base;
  for (let i = inflight.length - 1; i >= 0; i--) out = unsend(out, inflight[i].before, inflight[i].changes);
  return out;
}

// A write failed, so for everything in that write the cloud still holds what it held before
// (prev). Put those entries back into base; the next sync then sees them as still to upload,
// and a cloud update can no longer undo the edit on this phone.
/** @param {State} base @param {State} prev @param {Changes} changes @returns {State} */
export function unsend(base, prev, changes) {
  const tx = { ...base.tx };
  for (const id of [...changes.upserts.map((t) => t.id), ...changes.deletes]) {
    if (id in prev.tx) tx[id] = prev.tx[id]; else delete tx[id];
  }
  return { meta: changes.meta ? prev.meta : base.meta, tx };
}
