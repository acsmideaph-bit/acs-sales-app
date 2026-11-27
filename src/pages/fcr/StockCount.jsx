import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, Check, Copy, Plus, Search, X } from 'lucide-react'
import { toast } from 'sonner'
import { fmt } from '../../lib/dates'
import {
  STOCK_LINES, STOCK_LINE_LABELS, cleanCount, countedStockRows, stockCounted, stockRow, stockTotals,
} from '../../lib/fcrTemplates'
import { fetchLastCount, fetchStockSkus, sameSku, searchProducts } from '../../lib/stock'
import { confirm, prompt } from '../../components/ui'

// Customer stock count: its own full-screen page on top of the FCR, so the
// form stays short (Ronald, Nov 27, 2026). Optional. Edits go into
// form_data.stock_count and are saved with the FCR, so the usual rules apply:
// locked once submitted, and a change after the request asks the customer to
// confirm again. Two counts per SKU: units on hand, and display/demo units.
export function StockCount({ open, value, onChange, onDone, readOnly, accountId, fcrId, company, visitDate, ackOut }) {
  // Working list on this page: the counted rows saved on the FCR plus the
  // account's usual SKUs, not yet counted. Only counted rows go back to the
  // FCR, so opening the page (and its pre-fill) never changes the report or
  // resets an acknowledgement on its own.
  const [rows, setList] = useState([])
  const [loading, setLoading] = useState(false)
  const [source, setSource] = useState(null)       // where the pre-filled list came from
  const [last, setLast] = useState(undefined)      // previous count (undefined = not looked up yet)
  const [q, setQ] = useState('')
  const [hits, setHits] = useState([])
  const [searching, setSearching] = useState(false)
  const searchRef = useRef(null)

  const setRows = (next) => {
    const clean = next.map(stockRow)
    setList(clean)
    onChange({ rows: clean.filter(stockCounted) })
  }

  // On open: the saved count, then (editable) the account's usual SKUs below it.
  useEffect(() => {
    if (!open) return
    const saved = (value?.rows || []).map(stockRow)
    setList(saved)
    if (readOnly || !accountId) return
    let live = true
    setLoading(true)
    fetchStockSkus(accountId)
      .then((r) => {
        if (!live) return
        setSource(r.rows.length ? r.source : 'none')
        setList((cur) => [...cur, ...r.rows.filter((p) => !cur.some((c) => sameSku(c, p)))])
      })
      .catch((e) => live && toast.error(e.message))
      .finally(() => live && setLoading(false))
    return () => { live = false }
  }, [open, readOnly, accountId]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!open || readOnly || !accountId) return
    let live = true
    fetchLastCount(accountId, fcrId).then((l) => live && setLast(l)).catch(() => live && setLast(null))
    return () => { live = false }
  }, [open, readOnly, accountId, fcrId])

  // Search the SKU list as the KAM types.
  useEffect(() => {
    if (!q.trim()) { setHits([]); return }
    let live = true
    setSearching(true)
    const t = setTimeout(() => {
      searchProducts(q).then((h) => live && setHits(h)).catch(() => live && setHits([])).finally(() => live && setSearching(false))
    }, 250)
    return () => { live = false; clearTimeout(t) }
  }, [q])

  // Lock the page behind the sheet from scrolling.
  useEffect(() => {
    if (!open) return
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { document.body.style.overflow = prev }
  }, [open])

  if (!open) return null

  const shown = readOnly ? countedStockRows(value) : rows
  const counted = rows.filter(stockCounted)
  const totals = stockTotals(readOnly ? shown : counted)

  const setCell = (i, key, v) => setRows(rows.map((r, j) => (j === i ? { ...r, [key]: cleanCount(v) } : r)))
  const remove = (i) => setRows(rows.filter((_, j) => j !== i))
  const add = (p) => {
    const at = rows.findIndex((r) => sameSku(r, p))
    if (at < 0) setRows([...rows, p])
    setQ(''); setHits([])
    setTimeout(() => document.getElementById(`stock-${p.sap_code || p.description}`)?.focus(), 50)
  }
  const addTyped = async () => {
    const d = await prompt({ title: 'Add a model not in the list', label: 'Model / description', required: true, confirmLabel: 'Add' })
    if (d) add(stockRow({ description: d.slice(0, 120), line: 'OTHER' }))
  }
  const copyLast = async () => {
    if (counted.length && !await confirm({ title: 'Replace with the last count?', body: `The figures typed here are replaced by the count of ${fmt(last.visit_date)}.`, confirmLabel: 'Copy last count' })) return
    const base = rows.map((r) => ({ ...r, on_hand: '', display: '' }))
    for (const p of last.rows) {
      const at = base.findIndex((r) => sameSku(r, p))
      if (at >= 0) base[at] = { ...base[at], on_hand: p.on_hand, display: p.display }
      else base.push(p)
    }
    setRows(base)
    toast.success(`Copied the count of ${fmt(last.visit_date)}. Change what moved.`)
  }

  // Grouped by product line, keeping each row's index for editing.
  const groups = STOCK_LINES
    .map((line) => ({ line, items: shown.map((r, i) => ({ r, i })).filter(({ r }) => r.line === line) }))
    .filter((g) => g.items.length)

  const countInput = (r, i, key, label) => (
    <input id={key === 'on_hand' ? `stock-${r.sap_code || r.description}` : undefined}
      className="input h-10 w-full text-right tabular-nums text-[16px] sm:text-[13px]" inputMode="numeric" pattern="[0-9]*" placeholder="–"
      value={r[key]} onChange={(e) => setCell(i, key, e.target.value)} aria-label={`${label}: ${r.description}`} />
  )

  return (
    <div className="fixed inset-0 z-[45] bg-canvas flex flex-col" role="dialog" aria-modal="true" aria-label="Customer stock count">
      <header className="flex-shrink-0 bg-white border-b border-line">
        <div className="max-w-3xl mx-auto h-14 px-3 sm:px-4 flex items-center gap-2">
          <button className="btn-ghost -ml-1 px-2" onClick={onDone} aria-label="Back to the FCR"><ArrowLeft size={16} /> <span className="hidden sm:inline">FCR</span></button>
          <div className="min-w-0 flex-1">
            <h1 className="text-[15px] font-semibold leading-tight">Customer stock count</h1>
            <p className="text-[12px] text-ink-3 truncate">{company || 'Account'}{visitDate ? ` · ${fmt(visitDate)}` : ''}</p>
          </div>
          <button className="btn-primary" onClick={onDone}><Check size={14} /> Done</button>
        </div>
      </header>

      <main className="flex-1 overflow-y-auto">
        <div className="max-w-3xl mx-auto px-3 sm:px-4 py-4 space-y-4">
          {readOnly ? (
            !shown.length && <p className="panel px-4 py-6 text-[13px] text-ink-3 text-center">Not counted on this visit.</p>
          ) : (
            <>
              <p className="text-[12px] text-ink-3 leading-relaxed">
                Optional. Only SKUs with a figure are kept. Count the units on hand and the display or demo units, per SKU. Leave a cell blank if you did not count it; enter 0 if there are none.
                If you enter a count, the customer confirms it with the minutes.
                {ackOut && <strong className="block text-warn mt-1">The request has already gone out: saving a change here asks the customer to confirm again.</strong>}
              </p>

              <div className="panel p-3 space-y-2">
                <div className="relative">
                  <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-4 pointer-events-none" />
                  <input ref={searchRef} className="input h-10 pl-8 text-[16px] sm:text-[13px]" placeholder="Add SKU: model, HP or SAP code"
                    value={q} onChange={(e) => setQ(e.target.value)} enterKeyHint="search" />
                  {q && (
                    <div className="absolute left-0 right-0 top-full mt-1 bg-white border border-line-strong rounded shadow-sm max-h-72 overflow-y-auto z-10">
                      {searching && !hits.length && <p className="px-3 py-2 text-[12px] text-ink-4">Searching…</p>}
                      {!searching && !hits.length && <p className="px-3 py-2 text-[12px] text-ink-4">No SKU found. Try fewer words, or add it as a model not in the list.</p>}
                      {hits.map((h) => {
                        const there = rows.some((r) => sameSku(r, h))
                        return (
                          <button key={h.sap_code} type="button" className="w-full text-left px-3 py-2 border-b border-line last:border-b-0 hover:bg-canvas disabled:opacity-50" disabled={there} onClick={() => add(h)}>
                            <span className="block text-[13px]">{h.description}</span>
                            <span className="block text-2xs text-ink-4">{STOCK_LINE_LABELS[h.line]} · SAP {h.sap_code}{there ? ' · already listed' : ''}</span>
                          </button>
                        )
                      })}
                    </div>
                  )}
                </div>
                <div className="flex flex-wrap gap-x-3 gap-y-1">
                  {last && <button type="button" className="btn-ghost px-1 text-accent" onClick={copyLast}><Copy size={14} /> Copy last count ({fmt(last.visit_date)})</button>}
                  <button type="button" className="btn-ghost px-1 text-accent" onClick={addTyped}><Plus size={14} /> Model not in the list</button>
                </div>
                {source === 'account' && <p className="text-2xs text-ink-4">Listed: the SKUs this account bought from CMIP in the last 12 months. Add others with the search.</p>}
                {source === 'top' && <p className="text-2xs text-ink-4">No CMIP purchases on record for this account, so the top-selling SKUs are listed. Add others with the search.</p>}
                {source === 'none' && <p className="text-2xs text-ink-4">No SKU list yet (the admin loads it with the sales file). Add models with the button above.</p>}
              </div>
            </>
          )}

          {loading && <p className="text-[13px] text-ink-3 px-1">Loading this account's SKUs…</p>}

          {groups.map((g) => {
            const t = stockTotals(g.items.map(({ r }) => r).filter(stockCounted))
            return (
              <section key={g.line} className="panel overflow-hidden">
                <div className="flex items-center justify-between px-3 h-9 border-b border-line bg-canvas/60">
                  <span className="text-2xs font-semibold uppercase tracking-[0.05em] text-ink-2">{STOCK_LINE_LABELS[g.line]}</span>
                  <span className="text-[12px] text-ink-3 tabular-nums">{t.skus ? `${t.on_hand} on hand · ${t.display} display` : 'Not counted'}</span>
                </div>
                <div className={`grid ${readOnly ? 'grid-cols-[1fr_72px_72px]' : 'grid-cols-[1fr_64px_64px_28px]'} gap-x-2 px-3 pt-2 pb-1 text-2xs font-semibold uppercase tracking-[0.04em] text-ink-4`}>
                  <span>SKU</span><span className="text-right">On hand</span><span className="text-right">Display</span>{!readOnly && <span />}
                </div>
                <ul>
                  {g.items.map(({ r, i }) => (
                    <li key={`${r.sap_code}|${r.description}`} className={`grid ${readOnly ? 'grid-cols-[1fr_72px_72px]' : 'grid-cols-[1fr_64px_64px_28px]'} gap-x-2 items-center px-3 py-1.5 border-t border-line first:border-t-0`}>
                      <div className="min-w-0">
                        <p className="text-[13px] leading-snug break-words">{r.description}</p>
                        <p className="text-2xs text-ink-4">{r.sap_code ? `SAP ${r.sap_code}` : 'Typed in'}</p>
                      </div>
                      {readOnly ? (
                        <>
                          <span className="text-right tabular-nums text-[13px]">{r.on_hand}</span>
                          <span className="text-right tabular-nums text-[13px]">{r.display}</span>
                        </>
                      ) : (
                        <>
                          {countInput(r, i, 'on_hand', 'On hand')}
                          {countInput(r, i, 'display', 'Display / demo')}
                          <button type="button" className="btn-ghost h-7 w-7 px-0 text-ink-4" onClick={() => remove(i)} aria-label={`Remove ${r.description}`}><X size={14} /></button>
                        </>
                      )}
                    </li>
                  ))}
                </ul>
              </section>
            )
          })}

          {!readOnly && !loading && !rows.length && (
            <p className="panel px-4 py-6 text-[13px] text-ink-3 text-center">No SKUs listed yet. Search above to add the models the customer has.</p>
          )}
        </div>
      </main>

      <footer className="flex-shrink-0 bg-white border-t border-line">
        <div className="max-w-3xl mx-auto px-3 sm:px-4 h-14 flex items-center gap-3">
          <p className="flex-1 text-[13px] tabular-nums leading-tight">
            {totals.skus
              ? <><span className="font-semibold">{totals.on_hand}</span> on hand · <span className="font-semibold">{totals.display}</span> display / demo<span className="block text-2xs text-ink-4">{totals.skus} SKU{totals.skus === 1 ? '' : 's'} counted</span></>
              : <span className="text-ink-3">Nothing counted{readOnly ? '' : ' yet'}</span>}
          </p>
          <button className="btn-primary" onClick={onDone}><Check size={14} /> Done</button>
        </div>
      </footer>
    </div>
  )
}
