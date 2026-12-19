import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Network from 'expo-network';
import { loadData, saveData, freshData } from './storage';
import { budgetAlert, migrate, todayString, autoLogDue } from './logic';
import { sendBudgetAlert, rescheduleBillReminders } from './notify';
import { requestPersistentStorage, isWeb } from './platform';
import { cleanupReceipts } from './receipts';
import { cloudAvailable, watchAuth, watchUserData, writeChanges, signInEmail, createAccount, signOutCloud } from './cloud';
import { splitData, joinData, diff, deepEqual, unsend, remoteUpdate, confirmedBase } from './sync';

// App wide data store. The phone copy (AsyncStorage) is always kept so the app opens
// instantly and works offline. When signed in, changes also sync to Firestore.

const DataContext = createContext(null);
DataContext.displayName = 'DataContext';
export const useData = () => useContext(DataContext);

const MODE_KEY = 'budget-account-mode'; // 'local' once the person chooses phone-only
const BASE_KEY = 'budget-sync-base'; // { uid, base }: last state the cloud has confirmed
const COMBINE_KEY = 'budget-combine-on-sign-in'; // '1': add this device's data to the account's on first sync
const SAVE_DELAY = 600;
const SYNC_DELAY = 1200;

const periodOf = (day) => ({ year: Number(day.slice(0, 4)), month: Number(day.slice(5, 7)) });

export function DataProvider({ children }) {
  const [data, setDataState] = useState(null);
  const [user, setUser] = useState(undefined); // undefined until Firebase reports
  const [mode, setMode] = useState(null);
  const [modeLoaded, setModeLoaded] = useState(false);
  const [syncStatus, setSyncStatus] = useState('idle'); // idle | syncing | error
  const [syncError, setSyncError] = useState(null); // Firebase error code of the last failure
  const [online, setOnline] = useState(() => !(isWeb && typeof navigator !== 'undefined' && navigator.onLine === false));
  const [watchRound, setWatchRound] = useState(0); // bumped to listen to the cloud again after an error
  const [activityCategory, setActivityCategory] = useState('All'); // filter on the Activity tab
  const [draft, setDraft] = useState(null); // values for the Add screen to start from
  const [reminderCount, setReminderCount] = useState(0);
  const [autoLogged, setAutoLogged] = useState([]); // ids of payments logged automatically since the app opened
  const [today, setToday] = useState(todayString);
  const [period, setPeriod] = useState(() => periodOf(todayString()));

  const dataRef = useRef(null);
  const baseRef = useRef(null); // { uid, base } or null. In memory this includes uploads still in flight.
  const inflight = useRef([]); // [{ uid, before, changes }] uploads the cloud has not confirmed, oldest first
  const combineRef = useRef(false);
  const remoteRef = useRef({ meta: undefined, tx: undefined });
  const userRef = useRef(null);
  const saveTimer = useRef(null);
  const syncTimer = useRef(null);
  const todayRef = useRef(today);
  const onlineRef = useRef(online);
  const writeFailed = useRef(null); // error code while the last upload failed
  const listenFailed = useRef(null); // error code while listening to the cloud has stopped

  // Updates the ref straight away so sync code never reads a stale copy.
  const setData = useCallback((next) => {
    const v = typeof next === 'function' ? next(dataRef.current) : next;
    dataRef.current = v;
    setDataState(v);
  }, []);

  // ---- Local storage ----

  const persistNow = useCallback(() => {
    clearTimeout(saveTimer.current);
    if (dataRef.current) saveData(dataRef.current);
    // On disk, keep only what the cloud has confirmed (see confirmedBase).
    const b = baseRef.current;
    const saved = b ? { uid: b.uid, base: confirmedBase(b.base, inflight.current.filter((w) => w.uid === b.uid)) } : null;
    AsyncStorage.setItem(BASE_KEY, JSON.stringify(saved)).catch(() => {});
  }, []);

  useEffect(() => {
    let cleanup;
    (async () => {
      const [d, m, b, combine] = await Promise.all([
        loadData(),
        AsyncStorage.getItem(MODE_KEY).catch(() => null),
        AsyncStorage.getItem(BASE_KEY).catch(() => null),
        AsyncStorage.getItem(COMBINE_KEY).catch(() => null),
      ]);
      try { baseRef.current = b ? JSON.parse(b) : null; } catch { baseRef.current = null; }
      combineRef.current = combine === '1';
      dataRef.current = d;
      setDataState(d);
      setMode(m);
      setModeLoaded(true);
      // Remove receipt photos nothing uses any more (a form left unsaved, an undo, a restore).
      cleanup = setTimeout(() => { if (dataRef.current) cleanupReceipts(dataRef.current.transactions); }, 5000);
    })();
    requestPersistentStorage();
    return () => clearTimeout(cleanup);
  }, []);

  // ---- Cloud sync ----

  const showStatus = useCallback(() => {
    const failed = writeFailed.current || listenFailed.current;
    setSyncError(failed || null);
    setSyncStatus(inflight.current.length > 0 ? 'syncing' : failed ? 'error' : 'idle');
  }, []);

  const flush = useCallback(() => {
    clearTimeout(syncTimer.current);
    const u = userRef.current;
    const b = baseRef.current;
    if (!u || !dataRef.current || !b || b.uid !== u.uid) return;
    const local = splitData(dataRef.current);
    const changes = diff(b.base, local);
    if (changes.empty) return;
    const write = { uid: u.uid, before: b.base, changes };
    // In memory, treat these as sent at once so a cloud update arriving meanwhile cannot undo them.
    baseRef.current = { uid: u.uid, base: local };
    inflight.current = [...inflight.current, write];
    persistNow();
    showStatus();
    writeChanges(u.uid, changes).then(() => {
      writeFailed.current = null;
    }, (e) => {
      writeFailed.current = (e && e.code) || 'unknown';
      // The cloud refused these changes. Mark them as not sent, so they stay on this phone
      // and the next sync tries again.
      const cur = baseRef.current;
      if (cur && cur.uid === u.uid) baseRef.current = { uid: u.uid, base: unsend(cur.base, write.before, changes) };
    }).finally(() => {
      inflight.current = inflight.current.filter((w) => w !== write);
      persistNow();
      showStatus();
    });
  }, [persistNow, showStatus]);

  // which: 'meta' or 'tx', the side that just changed in the cloud.
  const applyRemote = useCallback((which) => {
    const u = userRef.current;
    const { meta, tx, fromCache } = remoteRef.current;
    if (!u || meta === undefined || tx === undefined || !dataRef.current) return;
    const local = splitData(dataRef.current);
    const b = baseRef.current;
    const first = !b || b.uid !== u.uid;
    const step = remoteUpdate({
      local, base: first ? null : b.base, remote: { meta: meta || {}, tx }, which, fromCache,
      trustCache: isWeb, combine: combineRef.current,
    });
    if (!step) return;
    baseRef.current = { uid: u.uid, base: step.base };
    if (first && combineRef.current) {
      combineRef.current = false;
      AsyncStorage.removeItem(COMBINE_KEY).catch(() => {});
    }
    if (!deepEqual(step.next, local)) {
      const joined = joinData(step.next);
      // Only replace when the cloud copy looks like app data.
      if (Array.isArray(joined.budgets)) setData(migrate(joined));
    }
    persistNow();
    clearTimeout(syncTimer.current);
    // After a refused upload, wait for the next edit or the next time the app opens before
    // trying again. Retrying on every cloud update would repeat the same failure in a loop.
    if (!writeFailed.current) syncTimer.current = setTimeout(flush, 0);
  }, [flush, persistNow, setData]);

  useEffect(() => watchAuth((u) => { userRef.current = u; setUser(u); }), []);

  useEffect(() => {
    if (!user || !modeLoaded || !data) return undefined;
    remoteRef.current = { meta: undefined, tx: undefined, fromCache: { meta: true, tx: true } };
    const stop = watchUserData(user.uid, {
      onMeta: (m, cached) => {
        const r = remoteRef.current;
        remoteRef.current = { ...r, meta: m, fromCache: { ...r.fromCache, meta: cached } };
        applyRemote('meta');
      },
      onTx: (t, cached) => {
        const r = remoteRef.current;
        remoteRef.current = { ...r, tx: t, fromCache: { ...r.fromCache, tx: cached } };
        applyRemote('tx');
      },
      // Firestore stops listening after an error; retrySync starts it again.
      onError: (e) => { listenFailed.current = (e && e.code) || 'unknown'; showStatus(); },
    });
    return stop;
    // Subscribe once per signed in account, after local data has loaded.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.uid, modeLoaded, data === null, watchRound]);

  // Second chance for anything that failed: listen again and upload what is still waiting.
  const retrySync = useCallback(() => {
    if (listenFailed.current) {
      listenFailed.current = null;
      setWatchRound((n) => n + 1);
    }
    flush();
  }, [flush]);

  // Save to the phone and queue an upload a moment after edits stop, rather than on every keystroke.
  useEffect(() => {
    if (!data) return;
    clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(persistNow, SAVE_DELAY);
    clearTimeout(syncTimer.current);
    syncTimer.current = setTimeout(flush, SYNC_DELAY);
  }, [data, persistNow, flush]);

  // ---- The date ----

  // The app can stay open (or sit in the background) past midnight. Move "today" on, and if the
  // month being looked at was the one that just ended, follow into the new month.
  const refreshDay = useCallback(() => {
    const t = todayString();
    const prev = todayRef.current;
    if (t === prev) return;
    todayRef.current = t;
    setToday(t);
    const was = periodOf(prev);
    setPeriod((p) => (p.year === was.year && p.month === was.month ? periodOf(t) : p));
  }, []);

  useEffect(() => {
    const id = setInterval(refreshDay, 60 * 1000);
    return () => clearInterval(id);
  }, [refreshDay]);

  // iOS may suspend the app soon after it leaves the screen, so write everything out then.
  // Coming back to the app is a good moment to retry a sync that failed, and to check the date.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => {
      if (s !== 'active') { persistNow(); flush(); } else { refreshDay(); retrySync(); }
    });
    return () => sub.remove();
  }, [persistNow, flush, retrySync, refreshDay]);

  // ---- Connection ----

  const setConnected = useCallback((up) => {
    const was = onlineRef.current;
    onlineRef.current = up;
    setOnline(up);
    if (up && !was) retrySync();
  }, [retrySync]);

  // Browser: the online and offline events.
  useEffect(() => {
    if (!isWeb || typeof window === 'undefined') return undefined;
    const up = () => setConnected(true);
    const down = () => setConnected(false);
    window.addEventListener('online', up);
    window.addEventListener('offline', down);
    return () => { window.removeEventListener('online', up); window.removeEventListener('offline', down); };
  }, [setConnected]);

  // Phone: expo-network. Unknown values count as online, so a missing answer never blocks syncing.
  useEffect(() => {
    if (isWeb) return undefined;
    const apply = (s) => setConnected(!!s && s.isConnected !== false && s.isInternetReachable !== false);
    let live = true;
    Network.getNetworkStateAsync().then((s) => { if (live) apply(s); }).catch(() => {});
    const sub = Network.addNetworkStateListener(apply);
    return () => { live = false; sub.remove(); };
  }, [setConnected]);

  // ---- Subscriptions and bills that log themselves ----

  // Whenever the data or the date changes (the app opening counts), add every payment that has
  // come due. Worked out from the latest data inside the update, so it can never run twice for
  // the same payment; the ids are the same on every device, so two devices make one copy.
  useEffect(() => {
    if (!data) return;
    let added = [];
    setData((d) => {
      const r = autoLogDue(d, todayRef.current);
      added = r.transactions;
      if (!added.length && r.recurring === d.recurring) return d;
      return { ...d, transactions: [...d.transactions, ...added], recurring: r.recurring };
    });
    if (added.length) setAutoLogged((ids) => [...ids, ...added.map((t) => t.id)]);
  }, [data, today, setData]);

  const dismissAutoLogged = useCallback(() => setAutoLogged([]), []);

  // ---- Bill reminders ----

  const recurring = data?.recurring;
  const billReminders = data?.settings.billReminders;
  const remindDaysBefore = data?.settings.remindDaysBefore;
  useEffect(() => {
    if (!recurring) return undefined;
    const t = setTimeout(() => {
      rescheduleBillReminders(recurring, billReminders, remindDaysBefore).then(setReminderCount);
    }, 800);
    return () => clearTimeout(t);
  }, [recurring, billReminders, remindDaysBefore, today]);

  // ---- Edits ----

  const update = useCallback((fn) => setData((d) => fn(d)), [setData]);

  const saveTx = useCallback((tx) => {
    const before = dataRef.current;
    const exists = before.transactions.some((t) => t.id === tx.id);
    const after = { ...before, transactions: exists ? before.transactions.map((t) => (t.id === tx.id ? tx : t)) : [...before.transactions, tx] };
    setData(after);
    if (exists || !before.settings.budgetAlerts) return null;
    const alert = budgetAlert(before, after, tx, before.settings.warnThreshold);
    if (alert) sendBudgetAlert(alert);
    return alert;
  }, [setData]);

  const delTx = useCallback((id) => update((d) => ({ ...d, transactions: d.transactions.filter((t) => t.id !== id) })), [update]);

  // ---- Account ----

  const chooseLocal = useCallback(async () => {
    await AsyncStorage.setItem(MODE_KEY, 'local').catch(() => {});
    setMode('local');
  }, []);

  // create: true makes a new account, false signs in to an existing one. Throws on failure.
  // combine: if the account already has data, add this device's data to it instead of replacing it.
  const signIn = useCallback(async (email, password, create, combine = false) => {
    combineRef.current = !!combine;
    if (combine) await AsyncStorage.setItem(COMBINE_KEY, '1').catch(() => {});
    else await AsyncStorage.removeItem(COMBINE_KEY).catch(() => {});
    if (create) await createAccount(email, password);
    else await signInEmail(email, password);
    await AsyncStorage.removeItem(MODE_KEY).catch(() => {});
    setMode(null);
  }, []);

  // From "this device only" mode: show the sign in screen again.
  const startSignIn = useCallback(async () => {
    await AsyncStorage.removeItem(MODE_KEY).catch(() => {});
    setMode(null);
  }, []);

  // True when this device holds changes the cloud has not confirmed yet.
  const hasUnsynced = useCallback(() => {
    const u = userRef.current;
    const b = baseRef.current;
    if (!u || !dataRef.current) return false;
    if (!b || b.uid !== u.uid) return dataRef.current.transactions.length > 0;
    return inflight.current.length > 0 || !diff(b.base, splitData(dataRef.current)).empty;
  }, []);

  // Signing out clears this device's copy; the data stays in the cloud account.
  const signOut = useCallback(async () => {
    flush();
    await signOutCloud();
    baseRef.current = null;
    inflight.current = [];
    writeFailed.current = null;
    listenFailed.current = null;
    setData(freshData());
    persistNow();
    showStatus();
  }, [flush, persistNow, setData, showStatus]);

  // Opens the Add screen with these values filled in (store, amount, category, ...).
  // billId and due: the subscription or bill being logged, so saving marks it paid.
  const startDraft = useCallback((values) => setDraft({ ...values, n: Date.now() }), []);

  const authReady = !cloudAvailable || user !== undefined;
  const ready = !!data && modeLoaded && authReady;
  const needsSignIn = ready && cloudAvailable && !user && mode !== 'local';

  const value = useMemo(() => ({
    data, setData, update, saveTx, delTx, period, setPeriod, today, reminderCount, autoLogged, dismissAutoLogged,
    ready, needsSignIn,
    activityCategory, setActivityCategory, draft, startDraft,
    account: { cloudAvailable, user: user || null, mode, syncStatus, syncError, online, hasUnsynced, retrySync, signIn, signOut, chooseLocal, startSignIn },
  }), [data, setData, update, saveTx, delTx, period, today, reminderCount, autoLogged, dismissAutoLogged, ready, needsSignIn, activityCategory, draft, startDraft,
    user, mode, syncStatus, syncError, online, hasUnsynced, retrySync, signIn, signOut, chooseLocal, startSignIn]);

  return <DataContext.Provider value={value}>{children}</DataContext.Provider>;
}
