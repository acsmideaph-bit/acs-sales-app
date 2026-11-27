import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { supabase } from '../../lib/supabase'
import { PH_REGIONS } from '../../lib/constants'
import { Modal, Field } from '../../components/ui'

// Sub-dealers are typed in by the KAM, under a dealer the KAM holds this
// month (dealers themselves come only from the TTA plan upload). Opened from
// the FCR so the KAM never leaves the report to profile a new sub-dealer.
const blank = { company_name: '', parent_dealer_id: '', region: '', owners: '', contact_person: '', contact_no: '', business_address: '' }

// The name is unique per account type (accounts_unique_name). On a slow
// mobile connection the first save can reach the database while the phone
// never gets the reply, so the KAM taps again and hits the unique index on
// their OWN sub-dealer. When that happens we pick the existing record instead
// of telling them to ask the RSM: the reassignment advice only applies when
// someone else holds the name.
const normName = (s) => s.replace(/\s+/g, ' ').trim()
const likeEscape = (s) => s.replace(/[\\%_]/g, (c) => `\\${c}`)

export function SubDealerQuickAdd({ open, onClose, onCreated, dealers, ownerId }) {
  const [form, setForm] = useState(blank)
  const [errors, setErrors] = useState({})
  const [saving, setSaving] = useState(false)
  const inFlight = useRef(false)  // state updates are async; a double tap could fire two inserts
  useEffect(() => { if (open) { setForm({ ...blank, parent_dealer_id: dealers.length === 1 ? dealers[0].id : '' }); setErrors({}) } }, [open, dealers])
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }))

  const save = async () => {
    const err = {}
    if (!form.company_name.trim()) err.company_name = 'Required'
    if (!form.parent_dealer_id) err.parent_dealer_id = 'Pick the dealer this sub-dealer buys from'
    if (!form.region) err.region = 'Required'
    setErrors(err)
    if (Object.keys(err).length) return
    if (inFlight.current) return
    inFlight.current = true
    setSaving(true)
    const name = normName(form.company_name)
    try {
      const { data, error } = await supabase.from('accounts').insert({
        ...form,
        company_name: name,
        account_type: 'sub_dealer',
        dealer_classification: 'SUB DEALER',
      }).select().single()
      if (!error) {
        toast.success(`${data.company_name} added`)
        onCreated(data)
        return
      }
      if (error.code !== '23505') { toast.error(error.message); return }

      // Duplicate name: find the existing sub-dealer. RLS returns it only if
      // this KAM (or their branch) can see it.
      const { data: found } = await supabase.from('accounts')
        .select('*').eq('account_type', 'sub_dealer').ilike('company_name', likeEscape(name))
      const existing = (found || []).find((a) => a.company_name.trim().toLowerCase() === name.toLowerCase())
      if (existing && existing.kam_id === ownerId && existing.active) {
        const under = dealers.find((d) => d.id === existing.parent_dealer_id)?.company_name
        toast.info(`${existing.company_name} is already in your sub-dealers${under ? ` (under ${under})` : ''}. Selected it for you.`)
        onCreated(existing)
        return
      }
      if (existing && existing.kam_id === ownerId) {
        toast.error(`${existing.company_name} is already yours but marked inactive. Ask the ACS admin to reactivate it.`)
        return
      }
      toast.error('A sub-dealer with this name is held by another KAM. Ask your RSM or the ACS admin to assign it to you.')
    } finally {
      inFlight.current = false
      setSaving(false)
    }
  }

  return (
    <Modal open={open} onClose={onClose} title="Add a sub-dealer" width="max-w-xl"
      footer={<><button className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" onClick={save} disabled={saving}>{saving ? 'Saving…' : 'Add and select'}</button></>}>
      <div className="grid sm:grid-cols-2 gap-3">
        <Field label="Sub-dealer name *" error={errors.company_name} className="sm:col-span-2"><input className="input" value={form.company_name} onChange={set('company_name')} autoFocus /></Field>
        <Field label="Buys from (your dealer) *" error={errors.parent_dealer_id} className="sm:col-span-2">
          <select className="input" value={form.parent_dealer_id} onChange={set('parent_dealer_id')}>
            <option value="">Select dealer</option>
            {dealers.map((d) => <option key={d.id} value={d.id}>{d.company_name} · BP {d.bp_code}</option>)}
          </select>
        </Field>
        <Field label="Region *" error={errors.region}>
          <select className="input" value={form.region} onChange={set('region')}>
            <option value="">Select region</option>
            {PH_REGIONS.map((r) => <option key={r}>{r}</option>)}
          </select>
        </Field>
        <Field label="Owner/s"><input className="input" value={form.owners} onChange={set('owners')} /></Field>
        <Field label="Contact person"><input className="input" value={form.contact_person} onChange={set('contact_person')} /></Field>
        <Field label="Contact no."><input className="input" inputMode="tel" value={form.contact_no} onChange={set('contact_no')} /></Field>
        <Field label="Business address" className="sm:col-span-2"><input className="input" value={form.business_address} onChange={set('business_address')} /></Field>
      </div>
      <p className="text-2xs text-ink-4 mt-3">Dealers come from the TTA plan by BP code and cannot be added here. A sub-dealer follows its dealer if the dealer moves to another KAM.</p>
    </Modal>
  )
}
