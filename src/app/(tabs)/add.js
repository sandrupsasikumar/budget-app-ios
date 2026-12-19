import React, { useRef } from 'react';
import AddEdit from '../../screens/AddEdit';
import { useData } from '../../state';
import { setPaidThrough } from '../../logic';

export default function AddScreen() {
  const { data, saveTx, delTx, update, draft } = useData();
  // When the draft is a subscription or bill being logged: { n, txId, billId, prev } once saved,
  // so the bill is marked paid once, and Undo puts it back as it was.
  const logged = useRef(null);

  const onSave = (tx) => {
    const alert = saveTx(tx);
    if (draft?.billId && draft.due && logged.current?.n !== draft.n) {
      const item = [...data.recurring.subscriptions, ...data.recurring.bills].find((x) => x.id === draft.billId);
      if (item) {
        const prev = item.paidThrough || '';
        logged.current = { n: draft.n, txId: tx.id, billId: draft.billId, prev };
        const paid = prev > draft.due ? prev : draft.due;
        update((d) => ({ ...d, recurring: setPaidThrough(d.recurring, draft.billId, paid) }));
      }
    }
    return alert;
  };

  const onUndo = (id) => {
    delTx(id);
    const l = logged.current;
    if (l && l.txId === id) {
      update((d) => ({ ...d, recurring: setPaidThrough(d.recurring, l.billId, l.prev) }));
      logged.current = null;
    }
  };

  // A new draft (logging a bill from Home or Plan) starts the form again with its values.
  return <AddEdit key={draft ? draft.n : 'new'} data={data} template={draft} onSave={onSave} onUndo={onUndo} />;
}
