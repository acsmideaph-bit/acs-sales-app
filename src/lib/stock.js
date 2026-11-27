import { supabase, rpc } from './supabase'
import { stockRow, countedStockRows } from './fcrTemplates'

// Data for the customer stock count page (see StockCount.jsx). The SKU list
// (products) and units sold per dealer (dealer_sku_sales) are loaded from the
// DSR / SAP gross-sales file by the admin; RLS decides what comes back.

const LINE = { RAC: 'RAC', LC: 'LC', WINDOW: 'WINDOW' }
const fromProduct = (p) => stockRow({ sap_code: p.sap_code, description: p.description, line: LINE[p.product_line] || 'OTHER' })

// The account's usual SKUs (bought in the last 12 months), or the top sellers
// when it has none (sub-dealers, new accounts). source: 'account' | 'top' | null.
export async function fetchStockSkus(accountId) {
  const data = await rpc('account_stock_skus', { p_account: accountId })
  const list = data || []
  return { rows: list.map(fromProduct), source: list[0]?.source || null }
}

// Search the SKU list: every word must appear in the description; a single
// word may also match the SAP or model code.
export async function searchProducts(text) {
  const words = String(text || '').toLowerCase().replace(/[^a-z0-9.\-/ ]/g, ' ').split(/\s+/).filter(Boolean).slice(0, 4)
  if (!words.length) return []
  let q = supabase.from('products').select('sap_code, description, model_code, product_line').eq('active', true)
  if (words.length === 1) q = q.or(`description.ilike.*${words[0]}*,sap_code.ilike.*${words[0]}*,model_code.ilike.*${words[0]}*`)
  else for (const w of words) q = q.ilike('description', `%${w}%`)
  const { data, error } = await q.order('description').limit(20)
  if (error) throw new Error(error.message)
  return (data || []).map(fromProduct)
}

// The most recent earlier count for this account, from FCRs the user can see.
export async function fetchLastCount(accountId, excludeFcrId) {
  let q = supabase.from('fcrs').select('id, visit_date, stock:form_data->stock_count')
    .eq('account_id', accountId).order('visit_date', { ascending: false }).limit(12)
  if (excludeFcrId) q = q.neq('id', excludeFcrId)
  const { data, error } = await q
  if (error) throw new Error(error.message)
  for (const f of data || []) {
    const rows = countedStockRows(f.stock)
    if (rows.length) return { visit_date: f.visit_date, rows }
  }
  return null
}

// Same SKU = same SAP code, or the same description for typed-in models.
export const sameSku = (a, b) => (a.sap_code && b.sap_code ? a.sap_code === b.sap_code : a.description.toLowerCase() === b.description.toLowerCase())
