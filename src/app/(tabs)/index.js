import React from 'react';
import { router } from 'expo-router';
import Dashboard from '../../screens/Dashboard';
import { useData } from '../../state';

export default function HomeScreen() {
  const { data, period, setPeriod, today, update, account, setActivityCategory, startDraft, autoLogged, dismissAutoLogged } = useData();
  const openCategory = (category) => { setActivityCategory(category); router.navigate('/activity'); };
  const logBill = (b) => { startDraft({ store: b.name, amount: b.cost, category: b.category, billId: b.id, due: b.due }); router.navigate('/add'); };
  return (
    <Dashboard data={data} period={period} setPeriod={setPeriod} today={today} update={update} synced={!!account.user}
      onOpenCategory={openCategory} onLogBill={logBill}
      autoLogged={autoLogged} onDismissAutoLogged={dismissAutoLogged} onEditTx={(t) => router.push(`/edit/${t.id}`)} />
  );
}
