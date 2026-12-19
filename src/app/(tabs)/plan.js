import React from 'react';
import { router } from 'expo-router';
import Plan from '../../screens/Plan';
import { useData } from '../../state';
import { nextDue } from '../../logic';

export default function PlanScreen() {
  const { data, update, startDraft, today } = useData();
  const log = (x) => { startDraft({ store: x.name, amount: x.cost, category: x.category, billId: x.id, due: nextDue(x, today) }); router.navigate('/add'); };
  return <Plan data={data} update={update} today={today} onLog={log} />;
}
