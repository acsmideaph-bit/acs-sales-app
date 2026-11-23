import { useEffect, useMemo, useState } from 'react'
import { useParams, useNavigate, useLocation, Link } from 'react-router-dom'
import { toast } from 'sonner'
import { ArrowLeft, Save, Send, Trash2, Undo2, FileDown, Copy, Plus, CalendarOff } from 'lucide-react'
import { format, addMonths, parseISO } from 'date-fns'
import { supabase, rpc } from '../../lib/supabase'
import { fetchAccounts, useProfiles } from '../../lib/data'
import { useAuth } from '../../context/AuthContext'
import { fmt, fmtDateTime, monthRange } from '../../lib/dates'
import { workingDays, PURPOSES, OTHERS, ACTIVITY_TYPES, PERIODS, newActivity, activityLabel, purposeChoice, planCalendarItems } from '../../lib/mcp'
import { fetchOwnedDealers, monthName } from '../../lib/targets'
import { downloadMcpPdf } from '../../lib/lazy'
import { MonthCalendar } from '../../components/MonthCalendar'
import { PageHeader, Spinner, StatusChip, Modal, Field, Segmented, confirm } from '../../components/ui'
import { notifyPendingChanged } from '../../components/Layout'
import { OtherAccountQuickAdd } from '../fcr/OtherAccountQuickAdd'

const newVisit = (date = '') => ({ id: crypto.randomUUID(), account_id: '', visit_date: date, period: 'AM', purpose: '', notes: '' })
const LEAVE = 'Personal Leave'
const byDate = (a, b) => (a.visit_date + a.period).localeCompare(b.visit_date + b.period)

export function PlanForm() {
  const { id } = useParams()
  const { state } = useLocation()
  const navigate = useNavigate()
  const { user, canFile } = useAuth()
  const { byId } = useProfiles()
  const [plan, setPlan] = useState(null)
  const [accounts, setAccounts] = useState([])
  const [view, setView] = useState('calendar')
  // { kind: 'visit'|'activity', index|null, v, readOnly?, leaveOnly? }
  const [editing, setEditing] = useState(null)
  const [addOther, setAddOther] = useState(false)
  const [busy, setBusy] = useState(false)
  const [dirty, setDirty] = useState(false)
  const [owned, setOwned] = useState([])

  const reloadAccounts = () => fetchAccounts().then(setAccounts)
  useEffect(() => { reloadAccounts() }, [])
  // Dealers come from the TTA plan month by month: plan the month's own list.
  useEffect(() => {
    if (!plan?.owner_id || !plan?.month) return
    fetchOwnedDealers(plan.owner_id, plan.month).then(setOwned).catch(() => setOwned([]))
  }, [plan?.owner_id, plan?.month])
  useEffect(() => {
    if (id) {
      supabase.from('itineraries').select('*').eq('id', id).single().then(({ data, error }) => {
        if (error) { toast.error('Plan not found'); navigate('/mcp/plan'); return }
        setPlan(data)
      })
    } else {
      const month = state?.month || format(addMonths(new Date(), 1), 'yyyy-MM-01')
      // One plan per KAM per month: open the existing one instead of a duplicate.
      supabase.from('itineraries').select('id').eq('owner_id', user.id).eq('month', month).maybeSingle().then(({ data }) => {
        if (data) navigate(`/mcp/plan/${data.id}`, { replace: true })
        else setPlan({ month, visits: [], notes: '', status: 'draft', owner_id: user.id })
      })
    }
  }, [id, state, user, navigate])

  const accById = useMemo(() => Object.fromEntries(accounts.map((a) => [a.id, a])), [accounts])
  if (!plan) return <Spinner />

  const isOwner = plan.owner_id === user.id
  const editable = isOwner && canFile && ['draft', 'rejected'].includes(plan.status)
  const visits = plan.visits || []
  const activities = plan.activities || []
  const { start, end } = monthRange(plan.month)
  const items = planCalendarItems(plan, accById)
  const ownedIds = new Set(owned.map((o) => o.account_id))
  const myAccounts = accounts.filter((a) => a.account_type === 'dealer' && ownedIds.has(a.id))
  const subAccounts = accounts.filter((a) => a.account_type === 'sub_dealer' && a.kam_id === plan.owner_id)
  const otherAccounts = accounts.filter((a) => a.account_type === 'other' && a.kam_id === plan.owner_id)
  const listedIds = new Set([...myAccounts, ...subAccounts, ...otherAccounts].map((a) => a.id))
  const uniqueAccounts = new Set(visits.map((v) => v.account_id)).size
  // Personal Leave can be added to an approved (or pending) plan without
  // sending it back (decision A, Nov 23, 2026); the RSM sees it marked.
  const canAddLeave = isOwner && canFile && plan.id && ['approved', 'pending_approval'].includes(plan.status)

  const setVisits = (fn) => { setPlan((p) => ({ ...p, visits: fn(p.visits || []) })); setDirty(true) }
  const setActivities = (fn) => { setPlan((p) => ({ ...p, activities: fn(p.activities || []) })); setDirty(true) }
  const inMonth = (d) => d >= start && d <= end
  const openNew = (date) => setEditing({ kind: 'visit', index: null, v: { ...newVisit(date), _choice: '' } })
  const openVisit = (i) => setEditing({ kind: 'visit', index: i, v: { ...visits[i], _choice: purposeChoice(visits[i].purpose) }, readOnly: !editable })
  const openActivity = (i) => setEditing({ kind: 'activity', index: i, v: { ...activities[i] }, readOnly: !editable })
  const setV = (patch) => setEditing((e) => ({ ...e, v: { ...e.v, ...patch } }))
  const switchKind = (kind) => setEditing((e) => ({ ...e, kind, v: kind === 'activity' ? { ...newActivity(e.v.visit_date) } : { ...newVisit(e.v.visit_date), _choice: '' } }))

  const saveVisit = () => {
    const { _choice, ...v } = editing.v
    if (!v.account_id || !v.visit_date) { toast.error('Pick an account and a date'); return }
    if (!inMonth(v.visit_date)) { toast.error(`Date must be within ${fmt(plan.month, 'MMMM yyyy')}`); return }
    if (_choice === OTHERS) v.purpose = String(v.purpose || '').trim() || OTHERS
    setVisits((list) => editing.index == null ? [...list, v] : list.map((x, i) => (i === editing.index ? v : x)))
    setEditing(null)
  }
  const saveActivity = async () => {
    const a = { ...editing.v, other: editing.v.activity === OTHERS ? String(editing.v.other || '').trim() : '' }
    if (!a.activity) { toast.error('Choose the activity'); return }
    if (a.activity === OTHERS && !a.other) { toast.error('Say what the activity is'); return }
    if (!a.visit_date || !inMonth(a.visit_date)) { toast.error(`Date must be within ${fmt(plan.month, 'MMMM yyyy')}`); return }
    if (a.activity !== 'Pro Shop Opening') a.account_id = ''
    if (editing.leaveOnly) {
      try {
        await rpc('add_leave_to_plan', { p_id: plan.id, p_date: a.visit_date, p_period: a.period, p_notes: a.notes || null })
        const { data } = await supabase.from('itineraries').select('*').eq('id', plan.id).single()
        setPlan(data); setEditing(null)
        toast.success('Leave added. Your RSM sees it marked "added after approval".')
      } catch (e) { toast.error(e.message) }
      return
    }
    setActivities((list) => editing.index == null ? [...list, a] : list.map((x, i) => (i === editing.index ? a : x)))
    setEditing(null)
  }
  const removeEntry = () => {
    if (editing.kind === 'activity') setActivities((l) => l.filter((_, i) => i !== editing.index))
    else setVisits((l) => l.filter((_, i) => i !== editing.index))
    setEditing(null)
  }

  const persist = async () => {
    const payload = { month: plan.month, visits: [...visits].sort(byDate), activities: [...activities].sort(byDate), notes: plan.notes || '' }
    if (plan.id) {
      const { error } = await supabase.from('itineraries').update(payload).eq('id', plan.id)
      if (error) throw error
      return plan.id
    }
    const { data, error } = await supabase.from('itineraries').insert(payload).select().single()
    if (error) throw error
    return data.id
  }

  const save = async () => {
    setBusy(true)
    try { const pid = await persist(); setDirty(false); toast.success('Saved as draft'); if (!plan.id) navigate(`/mcp/plan/${pid}`, { replace: true }) }
    catch (e) { toast.error(e.message) } finally { setBusy(false) }
  }

  const submit = async () => {
    if (!visits.length && !activities.length) { toast.error('Add at least one visit or activity'); return }
    setBusy(true)
    try {
      const pid = await persist()
      await rpc('submit_itinerary', { p_id: pid })
      toast.success('Submitted to your direct superior')
      notifyPendingChanged()
      const { data } = await supabase.from('itineraries').select('*').eq('id', pid).single()
      setPlan(data); setDirty(false)
      if (!plan.id) navigate(`/mcp/plan/${pid}`, { replace: true })
    } catch (e) { toast.error(e.message) } finally { setBusy(false) }
  }

  const reopen = async () => {
    if (!await confirm({ title: 'Revise this plan?', body: 'It goes back to draft and must be submitted and approved again.', confirmLabel: 'Revise' })) return
    try {
      await rpc('reopen_itinerary', { p_id: plan.id })
      const { data } = await supabase.from('itineraries').select('*').eq('id', plan.id).single()
      setPlan(data)
    } catch (e) { toast.error(e.message) }
  }

  const remove = async () => {
    if (!await confirm({ title: 'Delete this draft plan?', danger: true, confirmLabel: 'Delete' })) return
    const { error } = await supabase.from('itineraries').delete().eq('id', plan.id)
    if (error) toast.error(error.message); else navigate('/mcp/plan')
  }

  // Copy last month's visits (same weekday pattern) as a starting point.
  const copyPrevious = async () => {
    const prev = format(addMonths(parseISO(plan.month), -1), 'yyyy-MM-01')
    const { data } = await supabase.from('itineraries').select('visits').eq('owner_id', user.id).eq('month', prev).maybeSingle()
    if (!data?.visits?.length) { toast.message('No plan found for last month'); return }
    const shifted = data.visits.map((v) => {
      const d = parseISO(v.visit_date)
      const target = new Date(parseISO(plan.month).getFullYear(), parseISO(plan.month).getMonth(), Math.min(d.getDate(), 28))
      // move forward to the same weekday
      while (target.getDay() !== d.getDay()) target.setDate(target.getDate() + 1)
      const ds = format(target, 'yyyy-MM-dd')
      return ds <= end ? { ...v, id: crypto.randomUUID(), visit_date: ds } : null
    }).filter(Boolean)
    setVisits((list) => [...list, ...shifted])
    toast.success(`Copied ${shifted.length} visits. Review the dates before submitting.`)
  }

  const pdf = () => downloadMcpPdf({
    title: 'MCP Plan', month: plan.month, ownerName: byId[plan.owner_id]?.full_name || '', ownerTeam: byId[plan.owner_id]?.team,
    items: [
      ...visits.map((v) => ({ ...v, label: `${accById[v.account_id]?.company_name || 'Account'}${v.purpose ? ` - ${v.purpose}` : ''}` })),
      ...activities.flatMap((a) => (a.period === 'DAY' ? ['AM', 'PM'] : [a.period]).map((p) => ({ ...a, period: p, label: `[${activityLabel(a)}]${a.added_after_approval ? ' (added after approval)' : ''}` }))),
    ],
    summary: `${visits.length} visits · ${uniqueAccounts} accounts${activities.length ? ` · ${activities.length} non-visit ${activities.length === 1 ? 'activity' : 'activities'}` : ''} · status: ${plan.status.replace('_', ' ')}`,
  }, `MCP Plan ${fmt(plan.month, 'yyyy-MM')} - ${byId[plan.owner_id]?.full_name || ''}.pdf`)

  return (
    <>
      <PageHeader
        title={`MCP Plan · ${fmt(plan.month, 'MMMM yyyy')}`}
        subtitle={isOwner ? undefined : `${byId[plan.owner_id]?.full_name || ''} · ${byId[plan.owner_id]?.team || ''}`}
        back={<Link to="/mcp/plan" className="btn-ghost -ml-2 mb-1 text-ink-3"><ArrowLeft size={14} /> MCP Plan</Link>}
        actions={<>
          <StatusChip status={plan.status} />
          {plan.id && <button className="btn-secondary" onClick={pdf}><FileDown size={14} /> PDF</button>}
          {isOwner && canFile && plan.status === 'draft' && plan.id && <button className="btn-ghost text-bad" onClick={remove}><Trash2 size={14} /></button>}
          {canAddLeave && <button className="btn-secondary" onClick={() => setEditing({ kind: 'activity', index: null, leaveOnly: true, v: { ...newActivity(start), activity: LEAVE } })}><CalendarOff size={14} /> Add leave</button>}
          {isOwner && canFile && ['approved', 'pending_approval'].includes(plan.status) && <button className="btn-secondary" onClick={reopen}><Undo2 size={14} /> Revise</button>}
          {editable && <button className="btn-secondary" onClick={save} disabled={busy}><Save size={14} /> Save draft</button>}
          {editable && <button className="btn-primary" onClick={submit} disabled={busy}><Send size={14} /> Submit for approval</button>}
        </>} />

      {plan.status === 'rejected' && plan.review_comment && (
        <div className="mb-4 px-4 py-3 rounded border border-bad/30 bg-bad-soft text-[13px] text-bad">
          <strong>Returned by {byId[plan.reviewed_by]?.full_name || 'your superior'}:</strong> {plan.review_comment}
        </div>
      )}
      {plan.status === 'approved' && (
        <div className="mb-4 px-4 py-3 rounded border border-ok/30 bg-ok-soft text-[13px] text-ok">
          Approved by {byId[plan.reviewed_by]?.full_name} on {fmtDateTime(plan.reviewed_at)}{plan.review_comment ? `: ${plan.review_comment}` : ''}
        </div>
      )}

      <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 mb-4">
        <div className="panel px-4 py-3"><p className="text-2xs uppercase tracking-[0.05em] text-ink-3 font-semibold">Visits</p><p className="kpi">{visits.length}</p></div>
        <div className="panel px-4 py-3"><p className="text-2xs uppercase tracking-[0.05em] text-ink-3 font-semibold">Accounts</p><p className="kpi">{uniqueAccounts}</p></div>
        <div className="panel px-4 py-3"><p className="text-2xs uppercase tracking-[0.05em] text-ink-3 font-semibold">Working days</p><p className="kpi">{workingDays(plan.month)}</p></div>
        <div className="panel px-4 py-3"><p className="text-2xs uppercase tracking-[0.05em] text-ink-3 font-semibold">Visits / day</p><p className="kpi">{(visits.length / workingDays(plan.month)).toFixed(1)}</p></div>
        <div className="panel px-4 py-3 col-span-2 sm:col-span-1"><p className="text-2xs uppercase tracking-[0.05em] text-ink-3 font-semibold">Non-visit days</p><p className="kpi">{activities.reduce((n, a) => n + (a.period === 'DAY' ? 1 : 0.5), 0)}</p></div>
      </div>

      <div className="panel">
        <div className="panel-head flex-wrap gap-2 h-auto min-h-[44px] py-1.5">
          <Segmented value={view} onChange={setView} options={[{ value: 'calendar', label: 'Calendar' }, { value: 'list', label: 'List' }]} />
          <div className="flex gap-2">
            {editable && visits.length === 0 && <button className="btn-ghost" onClick={copyPrevious}><Copy size={14} /> Copy last month</button>}
            {editable && <button className="btn-secondary" onClick={() => openNew(start)}><Plus size={14} /> <span className="hidden sm:inline">Add visit or activity</span><span className="sm:hidden">Add</span></button>}
          </div>
        </div>
        {view === 'calendar' ? (
          <MonthCalendar month={plan.month} items={items} readOnly={!editable}
            onAddDay={openNew}
            onItemClick={(it) => (it.kind === 'activity' ? openActivity(activities.findIndex((a) => a.id === it.entryId)) : openVisit(visits.findIndex((v) => v.id === it.id)))} />
        ) : (
          <div className="overflow-x-auto">
            <table className="tbl">
              <thead><tr><th>Date</th><th>AM/PM</th><th>Account / activity</th><th>Purpose</th><th>Notes</th></tr></thead>
              <tbody>
                {[...visits.map((v) => ({ ...v, _k: 'visit' })), ...activities.map((a) => ({ ...a, _k: 'activity' }))].sort(byDate).map((e) => (
                  <tr key={e.id} className="clickable" onClick={() => (e._k === 'activity' ? openActivity(activities.findIndex((x) => x.id === e.id)) : openVisit(visits.findIndex((x) => x.id === e.id)))}>
                    <td className="tabular-nums whitespace-nowrap">{fmt(e.visit_date, 'EEE, MMM d')}</td><td>{e.period === 'DAY' ? 'Whole day' : e.period}</td>
                    {e._k === 'activity'
                      ? <><td className="text-ink-2 italic">{activityLabel(e)}{e.account_id ? ` · ${accById[e.account_id]?.company_name || ''}` : ''}{e.added_after_approval && <span className="chip-pending ml-2 not-italic">Added after approval</span>}</td><td className="text-ink-4">No FCR needed</td></>
                      : <><td className="font-medium">{accById[e.account_id]?.company_name}</td><td className="text-ink-2">{e.purpose}</td></>}
                    <td className="text-ink-2">{e.notes}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="p-4 border-t border-line">
          <Field label="Plan notes">
            <textarea className="input min-h-[60px]" disabled={!editable} value={plan.notes || ''} onChange={(e) => { setPlan({ ...plan, notes: e.target.value }); setDirty(true) }} placeholder="Leave days, trainings, out-of-town trips…" />
          </Field>
          {dirty && editable && <p className="text-[12px] text-warn mt-2">Unsaved changes.</p>}
        </div>
      </div>

      <Modal open={Boolean(editing)} onClose={() => setEditing(null)}
        title={!editing ? '' : editing.leaveOnly ? 'Add leave to the approved plan' : editing.readOnly ? (editing.kind === 'activity' ? 'Planned activity' : 'Planned visit') : editing.index == null ? 'Add to the plan' : editing.kind === 'activity' ? 'Edit activity' : 'Edit visit'}
        footer={editing?.readOnly ? <button className="btn-secondary" onClick={() => setEditing(null)}>Close</button> : <>
          {editing?.index != null && <button className="btn-ghost text-bad mr-auto" onClick={removeEntry}><Trash2 size={14} /> Remove</button>}
          <button className="btn-secondary" onClick={() => setEditing(null)}>Cancel</button>
          <button className="btn-primary" onClick={editing?.kind === 'activity' ? saveActivity : saveVisit}>{editing?.leaveOnly ? 'Add leave' : editing?.index == null ? 'Add' : 'Update'}</button>
        </>}>
        {editing && (
          <fieldset disabled={editing.readOnly} className="space-y-4">
            {editing.index == null && !editing.leaveOnly && !editing.readOnly && (
              <Segmented value={editing.kind} onChange={switchKind} options={[{ value: 'visit', label: 'Visit' }, { value: 'activity', label: 'Activity (no visit)' }]} />
            )}
            {editing.kind === 'visit' ? (
              <>
                <Field label="Account">
                  <select className="input" value={editing.v.account_id} onChange={(e) => setV({ account_id: e.target.value })}>
                    <option value="">Select account</option>
                    {editing.v.account_id && !listedIds.has(editing.v.account_id) && <option value={editing.v.account_id}>{accById[editing.v.account_id]?.company_name || 'Account'}</option>}
                    <optgroup label={`Dealers – ${monthName(plan.month)}`}>{myAccounts.map((a) => <option key={a.id} value={a.id}>{a.company_name} · BP {a.bp_code}</option>)}</optgroup>
                    <optgroup label="Sub-dealers">{subAccounts.map((a) => <option key={a.id} value={a.id}>{a.company_name}</option>)}</optgroup>
                    <optgroup label="Other accounts (not in TTA)">{otherAccounts.map((a) => <option key={a.id} value={a.id}>{a.company_name}{a.bp_code ? ` · BP ${a.bp_code}` : ''}</option>)}</optgroup>
                  </select>
                  {!editing.readOnly && <button type="button" className="btn-ghost text-accent px-0 mt-1" onClick={() => setAddOther(true)}><Plus size={14} /> Other account (not in TTA)</button>}
                </Field>
                <div className="grid grid-cols-2 gap-3">
                  <Field label="Date"><input type="date" className="input" min={start} max={end} value={editing.v.visit_date} onChange={(e) => setV({ visit_date: e.target.value })} /></Field>
                  <Field label="Period"><Segmented value={editing.v.period} onChange={(p) => !editing.readOnly && setV({ period: p })} options={[{ value: 'AM', label: 'AM' }, { value: 'PM', label: 'PM' }]} /></Field>
                </div>
                <Field label="Purpose">
                  <select className="input" value={editing.v._choice} onChange={(e) => setV({ _choice: e.target.value, purpose: e.target.value === OTHERS ? '' : e.target.value })}>
                    <option value="">Select purpose (optional)</option>
                    {PURPOSES.map((p) => <option key={p} value={p}>{p}</option>)}
                    <option value={OTHERS}>Others (specify)</option>
                  </select>
                  {editing.v._choice === OTHERS && <input className="input mt-2" autoFocus placeholder="Type the purpose" value={editing.v.purpose} onChange={(e) => setV({ purpose: e.target.value })} />}
                </Field>
              </>
            ) : (
              <>
                <Field label="Activity">
                  <select className="input" value={editing.v.activity} disabled={editing.leaveOnly} onChange={(e) => setV({ activity: e.target.value })}>
                    <option value="">Select activity</option>
                    {ACTIVITY_TYPES.map((a) => <option key={a} value={a}>{a === OTHERS ? 'Others (specify)' : a}</option>)}
                  </select>
                  {editing.v.activity === OTHERS && <input className="input mt-2" autoFocus placeholder="What is it? e.g. Training at head office" value={editing.v.other} onChange={(e) => setV({ other: e.target.value })} />}
                </Field>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <Field label="Date"><input type="date" className="input" min={start} max={end} value={editing.v.visit_date} onChange={(e) => setV({ visit_date: e.target.value })} /></Field>
                  <Field label="Period"><Segmented value={editing.v.period} onChange={(p) => !editing.readOnly && setV({ period: p })} options={PERIODS} /></Field>
                </div>
                {editing.v.activity === 'Pro Shop Opening' && (
                  <Field label="Dealer (optional)" hint="To have it in the dealer's visit history, also file an FCR for the day.">
                    <select className="input" value={editing.v.account_id || ''} onChange={(e) => setV({ account_id: e.target.value })}>
                      <option value="">No dealer</option>
                      {[...myAccounts, ...subAccounts, ...otherAccounts].map((a) => <option key={a.id} value={a.id}>{a.company_name}</option>)}
                    </select>
                  </Field>
                )}
                {editing.v.added_after_approval && <p className="text-[12px] text-warn">Added after the plan was approved{editing.v.added_at ? ` (${fmtDateTime(editing.v.added_at)})` : ''}.</p>}
                <p className="text-[12px] text-ink-3">{editing.leaveOnly ? 'The plan stays approved. Your RSM sees this leave marked "added after approval".' : 'No FCR is needed for an activity. It does not count as a missed visit.'}</p>
              </>
            )}
            <Field label="Notes"><textarea className="input min-h-[60px]" value={editing.v.notes || ''} onChange={(e) => setV({ notes: e.target.value })} /></Field>
          </fieldset>
        )}
      </Modal>
      <OtherAccountQuickAdd open={addOther} onClose={() => setAddOther(false)}
        onCreated={async (acc) => { setAddOther(false); await reloadAccounts(); setV({ account_id: acc.id }) }} />
    </>
  )
}
