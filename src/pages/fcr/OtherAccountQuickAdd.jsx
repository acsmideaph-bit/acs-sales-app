import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { rpc } from '../../lib/supabase'
import { PH_REGIONS } from '../../lib/constants'
import { Modal, Field } from '../../components/ui'

// "Other" account: a customer BP that is not in the TTA plan but may bring
// incremental sales (orientation, Nov 23, 2026). Added only through
// add_other_account(), which refuses a BP already in the plan or already
// added, and names who holds it. Opened from the FCR and the MCP Plan so the
// KAM never leaves the report.
export const PLAN_AREAS = ['NCR', 'NORTH LUZON', 'SOUTH LUZON', 'VISMIN']
const blank = { company_name: '', bp_code: '', no_bp: false, area: '', region: '', contact_person: '', contact_no: '', business_address: '' }

export function OtherAccountQuickAdd({ open, onClose, onCreated }) {
  const [form, setForm] = useState(blank)
  const [errors, setErrors] = useState({})
  const [saving, setSaving] = useState(false)
  useEffect(() => { if (open) { setForm(blank); setErrors({}) } }, [open])
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }))

  const save = async () => {
    const err = {}
    if (!form.company_name.trim()) err.company_name = 'Required'
    if (!form.no_bp && !form.bp_code.trim()) err.bp_code = 'Enter the BP code, or tick "No BP yet"'
    if (!form.area) err.area = 'Required'
    setErrors(err)
    if (Object.keys(err).length) return
    setSaving(true)
    try {
      const acc = await rpc('add_other_account', {
        p_company_name: form.company_name, p_bp_code: form.no_bp ? null : form.bp_code.trim(), p_no_bp: form.no_bp,
        p_area: form.area, p_region: form.region || null, p_contact_person: form.contact_person || null,
        p_contact_no: form.contact_no || null, p_business_address: form.business_address || null,
      })
      toast.success(`${acc.company_name} added as an Other account`)
      onCreated(acc)
    } catch (e) {
      // The database names where a duplicate BP or name already is.
      setErrors({ form: e.message })
    } finally { setSaving(false) }
  }

  return (
    <Modal open={open} onClose={onClose} title="Add an Other account (not in TTA)" width="max-w-xl"
      footer={<><button className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" onClick={save} disabled={saving}>{saving ? 'Saving…' : 'Add and select'}</button></>}>
      <div className="grid sm:grid-cols-2 gap-3">
        <Field label="Company name *" error={errors.company_name} className="sm:col-span-2"><input className="input" value={form.company_name} onChange={set('company_name')} autoFocus /></Field>
        <Field label="BP code *" error={errors.bp_code} hint="From SAP. Lets the app match its DSR sales.">
          <input className="input tabular-nums" inputMode="numeric" value={form.no_bp ? '' : form.bp_code} disabled={form.no_bp} onChange={set('bp_code')} placeholder={form.no_bp ? 'No BP yet' : '10000xxxxx'} />
        </Field>
        <label className="flex items-center gap-2 text-[13px] text-ink-2 sm:pt-6">
          <input type="checkbox" checked={form.no_bp} onChange={set('no_bp')} /> No BP yet (new customer)
        </label>
        <Field label="Area *" error={errors.area}>
          <select className="input" value={form.area} onChange={set('area')}>
            <option value="">Select area</option>
            {PLAN_AREAS.map((a) => <option key={a}>{a}</option>)}
          </select>
        </Field>
        <Field label="Region">
          <select className="input" value={form.region} onChange={set('region')}>
            <option value="">Select region</option>
            {PH_REGIONS.map((r) => <option key={r}>{r}</option>)}
          </select>
        </Field>
        <Field label="Contact person"><input className="input" value={form.contact_person} onChange={set('contact_person')} /></Field>
        <Field label="Contact no."><input className="input" inputMode="tel" value={form.contact_no} onChange={set('contact_no')} /></Field>
        <Field label="Business address" className="sm:col-span-2"><input className="input" value={form.business_address} onChange={set('business_address')} /></Field>
      </div>
      {errors.form && <p className="mt-3 px-3 py-2 rounded border border-bad/30 bg-bad-soft text-[13px] text-bad">{errors.form}</p>}
      <p className="text-2xs text-ink-4 mt-3">For customers outside the TTA plan that may bring incremental sales. No target applies. If the BP is added to a future TTA plan, the account becomes a regular dealer and keeps its visit history.</p>
    </Modal>
  )
}
