import React, { useState } from 'react';
import { View, Pressable } from 'react-native';
import { Card, H, Btn, Chip, ChipRow, Field, Label, Screen, T, Row, Icon, Bar, Toggle, useNumberText } from '../ui';
import { useTheme } from '../theme';
import { isWeb, confirmAction, say } from '../platform';
import DateField from '../DateField';
import {
  money, perYear, share, planSummary, MONTHS, goalStatus, nextDue, dueLabel, dayLabel, isValidDate, newId, todayString,
  parseAmount, round2, trackerTotal, autoLogProblem, autoLogStart,
} from '../logic';

// List edits are functions of the latest list, matched by id, so an edit can never land on the
// wrong row or undo a change that synced in after this screen last drew.
const patchById = (id, patch) => (list) => list.map((x) => (x.id === id ? { ...x, ...(typeof patch === 'function' ? patch(x) : patch) } : x));
const removeById = (id) => (list) => list.filter((x) => x.id !== id);

const Del = ({ onPress, label = 'Remove' }) => {
  const c = useTheme();
  return (
    <Pressable accessibilityLabel={label} onPress={onPress} hitSlop={8} style={{ padding: 6 }}>
      <Icon name="close" size={18} color={c.bad} />
    </Pressable>
  );
};

function NumField({ value, onChange, width = 90, label, placeholder = '0' }) {
  const [t, setT] = useNumberText(value, (v) => (v ? String(v) : ''), (s) => { const n = parseAmount(s); return Number.isNaN(n) ? 0 : n; });
  return (
    <Field style={{ width }} label={label} value={t} keyboardType="decimal-pad" placeholder={placeholder}
      onChangeText={(v) => { setT(v); const n = parseAmount(v); onChange(Number.isNaN(n) ? 0 : n); }} />
  );
}

// ---------- Goals ----------

// onPatch(patch or fn(goal) => patch)
function GoalCard({ g, today, onPatch, onDelete }) {
  const c = useTheme();
  const st = goalStatus(g, today);
  const [add, setAdd] = useState('');
  const [editing, setEditing] = useState(false);
  const contribute = (sign) => {
    const n = parseAmount(add);
    if (Number.isNaN(n) || n <= 0) return;
    onPatch((cur) => ({ saved: Math.max(0, round2(cur.saved + sign * n)) }));
    setAdd('');
  };
  return (
    <View style={{ paddingVertical: 12, borderTopWidth: 1, borderTopColor: c.line, gap: 8 }}>
      <Row style={{ justifyContent: 'space-between' }}>
        <Row style={{ gap: 6, flex: 1 }}>
          <Icon name={st.done ? 'checkmark-circle' : 'flag-outline'} size={18} color={st.done ? c.good : c.accent} />
          <T weight="700" style={{ flexShrink: 1 }}>{g.name || 'Untitled goal'}</T>
        </Row>
        <Pressable onPress={() => setEditing((v) => !v)} hitSlop={8}><T size={13} color={c.accent} weight="700">{editing ? 'Done' : 'Edit'}</T></Pressable>
      </Row>
      <Bar value={g.saved} max={g.target} color={st.done ? c.good : c.accent} height={10} />
      <Row style={{ justifyContent: 'space-between' }}>
        <T size={13}><T size={13} weight="800">{money(g.saved)}</T> of {money(g.target)}</T>
        <T size={13} muted>{Math.round(st.pct * 100)}%</T>
      </Row>
      {!st.done && st.perMonth != null && (
        <T size={12} color={st.overdue ? c.bad : c.muted}>
          {st.overdue ? `Target date passed with ${money(st.remaining)} to go` : `Save ${money(st.perMonth)} a month to reach it by ${dayLabel(g.targetDate, today)}`}
        </T>
      )}
      {!st.done && st.perMonth == null && <T size={12} muted>{money(st.remaining)} to go. Add a target date to see a monthly amount.</T>}
      <Row style={{ gap: 8 }}>
        <Field style={{ flex: 1 }} value={add} onChangeText={setAdd} keyboardType="decimal-pad" placeholder="Amount" accessibilityLabel={`Amount for ${g.name}`} />
        <Btn title="Add" icon="add" onPress={() => contribute(1)} />
        <Btn title="Take out" kind="soft" onPress={() => contribute(-1)} />
      </Row>
      {editing && (
        <View style={{ gap: 8 }}>
          <Field label="Name" value={g.name} onChangeText={(v) => onPatch({ name: v })} />
          <Row style={{ gap: 8 }}>
            <NumField label="Target ($)" value={g.target} width={120} onChange={(n) => onPatch({ target: n })} />
            <DateField style={{ flex: 1 }} label="Target date (optional)" optional value={g.targetDate}
              onChange={(v) => onPatch({ targetDate: v })} />
          </Row>
          <Btn title="Delete goal" kind="danger" icon="trash-outline" onPress={onDelete} />
        </View>
      )}
    </View>
  );
}

// onEdit(fn(goals) => goals)
function Goals({ goals, today, onEdit }) {
  const c = useTheme();
  const [name, setName] = useState(''), [target, setTarget] = useState(''), [date, setDate] = useState('');
  const total = goals.reduce((a, g) => a + g.saved, 0);
  const t = parseAmount(target);
  const ok = !!name.trim() && t > 0 && (!date || isValidDate(date));
  const add = () => {
    if (!ok) return;
    const goal = { id: newId(), name: name.trim(), target: t, saved: 0, targetDate: date };
    onEdit((gs) => [...gs, goal]);
    setName(''); setTarget(''); setDate('');
  };
  return (
    <Card>
      <H right={goals.length ? <T weight="800">{money(total)} saved</T> : null}
        sub="Track money you are putting aside. This is separate from spending.">Savings goals</H>
      {goals.length === 0 && <T muted size={14}>No goals yet. Try a trip fund or an emergency fund.</T>}
      {goals.map((g) => (
        <GoalCard key={g.id} g={g} today={today} onPatch={(p) => onEdit(patchById(g.id, p))} onDelete={() => onEdit(removeById(g.id))} />
      ))}
      <View style={{ gap: 8, marginTop: 10, paddingTop: 12, borderTopWidth: 1, borderTopColor: c.line }}>
        <T size={13} weight="700">New goal</T>
        <Field value={name} onChangeText={setName} placeholder="Name, e.g. Japan trip" />
        <Row style={{ gap: 8 }}>
          <Field style={{ flex: 1 }} value={target} onChangeText={setTarget} keyboardType="decimal-pad" placeholder="Target $" />
        </Row>
        <DateField label="Target date (optional)" optional value={date} onChange={setDate} />
        <Btn title="Add goal" icon="flag-outline" onPress={add} disabled={!ok} />
      </View>
    </Card>
  );
}

// ---------- Subscriptions and bills ----------

// Applies an edit to a subscription or bill. Automatic logging never reaches back in time:
// whenever it starts (switched on, a new due date, or the due date or category it was missing
// filled in again), it begins with the next due date.
function withAuto(cur, patch, today) {
  const next = { ...cur, ...patch };
  // A new due date starts a new schedule, so earlier payments no longer count against it.
  if ('dueDate' in patch) next.paidThrough = '';
  const starting = next.autoLog && !autoLogProblem(next) && (!cur.autoLog || !!autoLogProblem(cur) || 'dueDate' in patch);
  return starting ? { ...next, paidThrough: autoLogStart(next, today) } : next;
}

// One line per item; tap it to open the editor underneath.
// onEdit(fn(items) => items). categories: budget category names. methods: payment methods.
// onLog(item): record a payment of it as an expense.
function CostList({ title, items, onEdit, remindersOn, categories, methods, onLog, today }) {
  const c = useTheme();
  const [open, setOpen] = useState(null);
  const set = (id, patch) => onEdit(patchById(id, (cur) => withAuto(cur, patch, today)));
  const add = () => {
    const item = { id: newId(), name: '', cost: 0, frequency: 'Monthly', dueDate: '', remind: true, category: '', paidThrough: '', autoLog: false, method: '' };
    onEdit((list) => [...list, item]);
    setOpen(item.id);
  };
  const remove = (x) => {
    const go = () => onEdit(removeById(x.id));
    if (x.name) confirmAction(`Remove ${x.name}?`, 'Expenses already logged for it are kept.', 'Remove', go); else go();
  };
  return (
    <Card>
      <H right={<T weight="800">{money(items.reduce((a, x) => a + perYear(x), 0))} / yr</T>}
        sub={isWeb ? 'Tap one to change it. Add a due date to see it under Coming up on Home.' : remindersOn ? 'Tap one to change it. Add a due date to get a reminder before it is charged.' : 'Tap one to change it. Bill reminders are off in Budget settings.'}>{title}</H>
      {items.length === 0 && <T muted size={14} style={{ marginBottom: 4 }}>Nothing here yet.</T>}
      {items.map((x) => {
        const due = nextDue(x, today);
        const isOpen = open === x.id;
        const paid = x.paidThrough && isValidDate(x.paidThrough) ? `paid ${dayLabel(x.paidThrough, today).replace(/^(Today|Tomorrow|Yesterday)$/, (w) => w.toLowerCase())}` : null;
        const problem = autoLogProblem(x);
        const auto = !!x.autoLog && !problem;
        const facts = [x.frequency, x.category || null, due ? `due ${dueLabel(due, today).replace(/^(Today|Tomorrow|Yesterday)$/, (w) => w.toLowerCase())}` : paid, auto ? 'logs itself' : null].filter(Boolean).join('  ·  ');
        return (
          <View key={x.id} style={{ borderTopWidth: 1, borderTopColor: c.line }}>
            <Pressable onPress={() => setOpen(isOpen ? null : x.id)} accessibilityRole="button" accessibilityState={{ expanded: isOpen }}
              accessibilityLabel={`${x.name || 'New item'}, ${money(x.cost)} ${x.frequency}`}
              style={{ paddingVertical: 10, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <Icon name={isOpen ? 'chevron-down' : 'chevron-forward'} size={16} color={c.muted} />
              <View style={{ flex: 1 }}>
                <Row style={{ gap: 6 }}>
                  <T weight="600" numberOfLines={1} color={x.name ? c.text : c.muted} style={{ flexShrink: 1 }}>{x.name || 'New item'}</T>
                  {auto ? <Icon name="repeat" size={14} color={c.accent} accessibilityLabel="Logs automatically" /> : null}
                </Row>
                <T size={12} muted numberOfLines={1}>{facts}</T>
              </View>
              <View style={{ alignItems: 'flex-end' }}>
                <T weight="700">{money(x.cost)}</T>
                {x.frequency === 'Annually' ? <T size={11} muted>{money(perYear(x) / 12)}/mth</T> : null}
              </View>
            </Pressable>
            {isOpen && (
              <View style={{ paddingBottom: 12, gap: 10 }}>
                <Row style={{ gap: 8, alignItems: 'flex-end' }}>
                  <Field style={{ flex: 1 }} label="Name" value={x.name} placeholder="e.g. Netflix" onChangeText={(v) => set(x.id, { name: v })} />
                  <NumField label="Cost ($)" value={x.cost} onChange={(n) => set(x.id, { cost: n })} />
                </Row>
                <Row style={{ gap: 6 }}>
                  {['Monthly', 'Annually'].map((f) => <Chip key={f} label={f} active={x.frequency === f} onPress={() => set(x.id, { frequency: f })} />)}
                </Row>
                <View>
                  <Label>Budget category (used when you log a payment)</Label>
                  <ChipRow>
                    {categories.map((k) => <Chip key={k} label={k} active={x.category === k} onPress={() => set(x.id, { category: x.category === k ? '' : k })} />)}
                  </ChipRow>
                </View>
                <Row style={{ gap: 8, alignItems: 'flex-end' }}>
                  <DateField style={{ flex: 1 }} label="Due date (optional)" optional value={x.dueDate || ''}
                    onChange={(v) => set(x.id, { dueDate: v })} accessibilityLabel={`${x.name} due date`} />
                  {!isWeb && <Chip label="Remind" icon="notifications-outline" active={!!x.remind} onPress={() => set(x.id, { remind: !x.remind })} />}
                </Row>
                <View style={{ gap: 6 }}>
                  <Toggle label="Log automatically" value={!!x.autoLog}
                    sub={x.autoLog && problem ? `Paused. ${problem}`
                      : x.autoLog ? `Added to Activity on each due date, from ${due ? dueLabel(due, today).replace(/^(Today|Tomorrow)$/, (w) => w.toLowerCase()) : 'the next one'} on. If the app is closed then, it is added the next time you open it.`
                        : 'Add it to Activity by itself on each due date, instead of tapping Log a payment.'}
                    onChange={(v) => {
                      if (v && problem) { say('Almost ready', `${problem} Automatic logging needs a name, a due date and a budget category.`); return; }
                      set(x.id, { autoLog: v });
                    }} />
                  {x.autoLog ? (
                    <View>
                      <Label>Paid with</Label>
                      <ChipRow>
                        {methods.map((m) => <Chip key={m} label={m} active={x.method === m} onPress={() => set(x.id, { method: x.method === m ? '' : m })} />)}
                      </ChipRow>
                    </View>
                  ) : null}
                </View>
                <Row style={{ gap: 8 }}>
                  <Btn style={{ flex: 1 }} title="Log a payment" icon="add-circle-outline" kind="soft" disabled={!(x.name || '').trim()} onPress={() => onLog(x)} />
                  <Btn title="Remove" kind="ghost" icon="trash-outline" onPress={() => remove(x)} />
                </Row>
              </View>
            )}
          </View>
        );
      })}
      <Btn title="Add" icon="add" kind="soft" style={{ marginTop: 8 }} onPress={add} />
    </Card>
  );
}

// ---------- Shared costs (gifts, trips) ----------

// onEdit(fn(items) => items)
function ShareList({ title, items, onEdit, groupLabel }) {
  const c = useTheme();
  const [g, setG] = useState(''), [it, setIt] = useState(''), [cost, setCost] = useState(''), [p, setP] = useState('1');
  const [open, setOpen] = useState(null);
  const groups = [...new Set(items.map((x) => x.group))];
  const add = () => {
    const n = parseAmount(cost), people = parseAmount(p);
    if (!g.trim() || Number.isNaN(n)) return;
    const item = { id: newId(), group: g.trim(), item: it.trim(), cost: n, people: people > 0 ? people : 1 };
    onEdit((list) => [...list, item]);
    setIt(''); setCost('');
  };
  return (
    <Card>
      <H right={<T weight="800">{money(items.reduce((a, x) => a + share(x), 0))}</T>} sub="Your share after splitting. Tap a name to see its items and add more.">{title}</H>
      {groups.map((grp) => {
        const rows = items.filter((x) => x.group === grp);
        const sum = rows.reduce((a, x) => a + share(x), 0);
        const isOpen = open === grp;
        return (
          <View key={grp} style={{ borderTopWidth: 1, borderTopColor: c.line }}>
            <Pressable onPress={() => { setOpen(isOpen ? null : grp); if (!isOpen) setG(grp); }} accessibilityRole="button" accessibilityState={{ expanded: isOpen }}
              style={{ paddingVertical: 10, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <Icon name={isOpen ? 'chevron-down' : 'chevron-forward'} size={16} color={c.muted} />
              <T weight="600" style={{ flex: 1 }}>{grp}</T>
              <T size={12} muted>{rows.length} item{rows.length > 1 ? 's' : ''}</T>
              <T weight="700" style={{ width: 80, textAlign: 'right' }}>{money(sum)}</T>
            </Pressable>
            {isOpen && rows.map((x) => (
              <Row key={x.id} style={{ paddingVertical: 4, paddingLeft: 24 }}>
                <T size={14} style={{ flex: 1 }} numberOfLines={1}>{x.item || '(no item)'}</T>
                <T size={12} muted style={{ marginRight: 8 }}>{money(x.cost)}{x.people > 1 ? ` ÷ ${x.people}` : ''}</T>
                <T size={14} weight="700" style={{ width: 72, textAlign: 'right' }}>{money(share(x))}</T>
                <Del label={`Remove ${x.item || 'item'}`} onPress={() => onEdit(removeById(x.id))} />
              </Row>
            ))}
          </View>
        );
      })}
      <View style={{ gap: 8, marginTop: 8, paddingTop: 10, borderTopWidth: 1, borderTopColor: c.line }}>
        <Row style={{ gap: 8 }}>
          <Field style={{ flex: 1 }} label={groupLabel} value={g} onChangeText={setG} />
          <Field style={{ flex: 1 }} label="Item" value={it} onChangeText={setIt} />
        </Row>
        <Row style={{ gap: 8, alignItems: 'flex-end' }}>
          <Field style={{ flex: 1 }} label="Total cost" value={cost} onChangeText={setCost} keyboardType="decimal-pad" />
          <Field style={{ flex: 1 }} label="People sharing" value={p} onChangeText={setP} keyboardType="number-pad" />
          <Btn title="Add" onPress={add} />
        </Row>
      </View>
    </Card>
  );
}

// ---------- Monthly trackers ----------

// Costs that change month to month (a sport, a hobby). Each one has twelve monthly amounts.
// onEdit(fn(trackers) => trackers)
function Trackers({ trackers, onEdit }) {
  const c = useTheme();
  const [open, setOpen] = useState(null);
  const add = () => {
    const t = { id: newId(), name: '', months: Array(12).fill(0) };
    onEdit((list) => [...list, t]);
    setOpen(t.id);
  };
  const remove = (t) => {
    const go = () => onEdit(removeById(t.id));
    if (trackerTotal(t) > 0 || t.name) confirmAction(`Remove ${t.name || 'this tracker'}?`, 'Its monthly amounts are removed too.', 'Remove', go); else go();
  };
  return (
    <Card>
      <H right={trackers.length ? <T weight="800">{money(trackers.reduce((a, t) => a + trackerTotal(t), 0))}</T> : null}
        sub="For costs that change each month, like a sport or a hobby. Tap one to fill in its months.">Monthly trackers</H>
      {trackers.length === 0 && <T muted size={14} style={{ marginBottom: 4 }}>Nothing here yet.</T>}
      {trackers.map((t) => {
        const isOpen = open === t.id;
        return (
          <View key={t.id} style={{ borderTopWidth: 1, borderTopColor: c.line }}>
            <Pressable onPress={() => setOpen(isOpen ? null : t.id)} accessibilityRole="button" accessibilityState={{ expanded: isOpen }}
              style={{ paddingVertical: 10, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <Icon name={isOpen ? 'chevron-down' : 'chevron-forward'} size={16} color={c.muted} />
              <T weight="600" style={{ flex: 1 }} color={t.name ? c.text : c.muted} numberOfLines={1}>{t.name || 'New tracker'}</T>
              <T weight="700">{money(trackerTotal(t))}</T>
            </Pressable>
            {isOpen && (
              <View style={{ paddingBottom: 12, gap: 10 }}>
                <Field label="Name" value={t.name} placeholder="e.g. Badminton" onChangeText={(v) => onEdit(patchById(t.id, { name: v }))} />
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                  {t.months.map((v, i) => (
                    <View key={MONTHS[i]} style={{ flexBasis: '30%', flexGrow: 1 }}>
                      <NumField label={MONTHS[i]} value={v} width="100%"
                        onChange={(n) => onEdit(patchById(t.id, (cur) => ({ months: cur.months.map((x, j) => (j === i ? n : x)) })))} />
                    </View>
                  ))}
                </View>
                <Btn title="Remove tracker" kind="ghost" icon="trash-outline" onPress={() => remove(t)} />
              </View>
            )}
          </View>
        );
      })}
      <Btn title="Add tracker" icon="add" kind="soft" style={{ marginTop: 8 }} onPress={add} />
    </Card>
  );
}

// onLog(item): open the Add screen filled in with that subscription or bill.
export default function Plan({ data, update, onLog, today = todayString() }) {
  const c = useTheme();
  const r = data.recurring;
  // Edits apply to the latest data, not the copy this screen drew from.
  const editList = (key) => (fn) => update((d) => ({ ...d, recurring: { ...d.recurring, [key]: fn(d.recurring[key]) } }));
  const sum = planSummary(r);
  const categories = data.budgets.map((b) => b.category);

  return (
    <Screen>
      <Goals goals={data.goals} today={today} onEdit={(fn) => update((d) => ({ ...d, goals: fn(d.goals) }))} />

      <Card>
        <H sub="Planning only. Actual payments are logged as expenses.">Set aside each month</H>
        {sum.lines.map((l, i) => (
          <Row key={`${i}-${l.label}`} style={{ paddingVertical: 6, borderTopWidth: 1, borderTopColor: c.line }}>
            <T style={{ flex: 1 }} numberOfLines={1}>{l.label}</T>
            <T muted style={{ width: 90, textAlign: 'right' }}>{money(l.perYear)}</T>
            <T weight="700" style={{ width: 80, textAlign: 'right' }}>{money(l.perMonth)}</T>
          </Row>
        ))}
        <Row style={{ paddingTop: 8, borderTopWidth: 1, borderTopColor: c.line }}>
          <T weight="800" style={{ flex: 1 }}>Total</T>
          <T weight="800" muted style={{ width: 90, textAlign: 'right' }}>{money(sum.totalYear)}</T>
          <T weight="800" color={c.accent} style={{ width: 80, textAlign: 'right' }}>{money(sum.totalMonth)}</T>
        </Row>
        <T size={11} muted style={{ marginTop: 4 }}>Per year, per month</T>
      </Card>

      <CostList title="Subscriptions" items={r.subscriptions} onEdit={editList('subscriptions')} remindersOn={data.settings.billReminders}
        categories={categories} methods={data.methods} onLog={onLog} today={today} />
      <CostList title="Annual bills" items={r.bills} onEdit={editList('bills')} remindersOn={data.settings.billReminders}
        categories={categories} methods={data.methods} onLog={onLog} today={today} />
      <ShareList title="Gifts and birthdays" groupLabel="Person" items={r.gifts} onEdit={editList('gifts')} />
      <ShareList title="Trips and outings" groupLabel="Trip" items={r.trips} onEdit={editList('trips')} />
      <Trackers trackers={r.trackers} onEdit={editList('trackers')} />
    </Screen>
  );
}
