import { File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import * as DocumentPicker from 'expo-document-picker';
import { isWeb, say, confirmAction } from './platform';
import {
  transactionsToCsv, csvToTransactions, newId, migrate, todayString, isValidDate, addCategory, FALLBACK_CATEGORY, INCOME,
} from './logic';

// Web: share sheet with a file where supported (iPhone: Save to Files, AirDrop, Mail),
// otherwise a normal download. Native: write to cache then open the share sheet.
async function shareOrDownload(filename, text, mimeType) {
  if (isWeb) {
    const blob = new Blob([text], { type: mimeType });
    try {
      const file = new window.File([blob], filename, { type: mimeType });
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({ files: [file], title: filename });
        return true;
      }
    } catch (e) {
      if (e && e.name === 'AbortError') return false; // person closed the share sheet
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    return true;
  }
  if (!(await Sharing.isAvailableAsync())) {
    say('Sharing is not available', 'This device cannot open the share sheet.');
    return false;
  }
  const file = new File(Paths.cache, filename);
  if (file.exists) file.delete();
  file.create();
  file.write(text);
  await Sharing.shareAsync(file.uri, { mimeType, dialogTitle: filename });
  return true;
}

export async function exportCsv(data) {
  try {
    await shareOrDownload(`budget-transactions-${todayString()}.csv`, transactionsToCsv(data.transactions), 'text/csv');
  } catch (e) {
    say('Export failed', String(e.message || e));
  }
}

// Returns true when the backup was handed to the share sheet or downloaded.
export async function exportBackup(data) {
  try {
    const { lastBackup, ...rest } = data.settings;
    const copy = { ...data, settings: rest };
    return await shareOrDownload(`budget-backup-${todayString()}.json`, JSON.stringify(copy, null, 1), 'application/json');
  } catch (e) {
    say('Backup failed', String(e.message || e));
    return false;
  }
}

async function readPicked(asset) {
  if (isWeb) {
    if (asset.file && asset.file.text) return asset.file.text();
    const res = await fetch(asset.uri);
    return res.text();
  }
  return new File(asset.uri).text();
}

// Restores a JSON backup or merges a CSV. Calls replaceAll or update on the app data.
export async function importFile(data, { update, replaceAll }) {
  try {
    const res = await DocumentPicker.getDocumentAsync({ type: '*/*', copyToCacheDirectory: true });
    if (res.canceled || !res.assets?.length) return;
    const asset = res.assets[0];
    const text = await readPicked(asset);
    // iPhone can rename a file when it is saved or shared, so also look at what is inside.
    if ((asset.name || '').toLowerCase().endsWith('.json') || text.trimStart().startsWith('{')) {
      const parsed = JSON.parse(text);
      if (!Array.isArray(parsed.transactions) || !Array.isArray(parsed.budgets)) throw new Error('Not a backup from this app');
      const restore = () => {
        try {
          const d = migrate(parsed);
          // Without a readable date a transaction would never show in any month.
          const good = d.transactions.filter((t) => isValidDate(t.date));
          const dropped = d.transactions.length - good.length;
          replaceAll({ ...d, transactions: good });
          say('Backup restored', `${good.length} transactions loaded.${dropped ? ` ${dropped} with a date that could not be read were left out.` : ''} Receipt photos are not included in backups.`);
        } catch (e) {
          say('Import failed', String(e.message || e));
        }
      };
      // Restoring replaces everything, so ask first when there is something to lose.
      const have = data.transactions.length;
      if (have > 0) {
        confirmAction('Replace everything with this backup?',
          `The backup has ${parsed.transactions.length} transactions. It replaces the ${have} in the app now, along with your budgets, goals and plans.`,
          'Restore', restore);
      } else {
        restore();
      }
    } else {
      const cats = [...data.budgets.map((b) => b.category), INCOME];
      const { transactions, skipped, uncategorised } = csvToTransactions(text, cats);
      const key = (t) => `${t.date}|${t.category}|${t.amount}|${(t.description || '').trim()}|${(t.store || '').trim()}`;
      const have = new Set(data.transactions.map(key));
      const fresh = transactions.filter((t) => !have.has(key(t)));
      update((d) => {
        const next = { ...d, transactions: [...d.transactions, ...fresh.map((t) => ({ ...t, id: newId(), split: null, receipt: null }))] };
        const needsFallback = fresh.some((t) => t.category === FALLBACK_CATEGORY) && !d.budgets.some((b) => b.category === FALLBACK_CATEGORY);
        return needsFallback ? addCategory(next, FALLBACK_CATEGORY) : next;
      });
      const parts = [`${fresh.length} added`, `${transactions.length - fresh.length} duplicates ignored`];
      if (skipped) parts.push(`${skipped} rows skipped (no readable date or amount)`);
      if (uncategorised) parts.push(`${uncategorised} put in ${FALLBACK_CATEGORY} because their category is not in your budget`);
      say('Import finished', `${parts.join(', ')}.`);
    }
  } catch (e) {
    say('Import failed', String(e.message || e));
  }
}
