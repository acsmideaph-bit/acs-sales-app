// Sets NEW temporary passwords and writes them, with each person's email,
// to an Excel file grouped by RSM, plus a Leadership & Admins tab.
// It also checks and fixes the login itself (missing, unconfirmed, banned),
// so it doubles as the fix when people cannot sign in.
//
// Run on YOUR computer only. It needs the Supabase service role key, which
// must never be committed, pasted in chat or put in the browser app:
//   SUPABASE_URL=https://hpfuxyucdlqjjqxeujeo.supabase.co \
//   SUPABASE_SERVICE_ROLE_KEY=... node scripts/reset-passwords.mjs
//
// Options
//   --dry-run              check every login and print problems; change nothing
//   --roles=kam            whose password to reset (default: kam). Example:
//                          --roles=kam,rsm   or   --roles=all-but-admins
//   --emails=a@x,b@y       reset only these people (overrides --roles)
// Admin passwords are never reset here (admins also use two-step login).
//
// Output: "ACS Temporary Passwords <date>.xlsx" in "Presentation and Quotation/"
// (git-ignored). Hand each password out privately, ask users to change it
// under Account, then delete the file.
import { createClient } from '@supabase/supabase-js'
import { randomInt } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import XLSX from 'xlsx-js-style'

const url = process.env.SUPABASE_URL
const key = process.env.SUPABASE_SERVICE_ROLE_KEY
const arg = (n) => (process.argv.find((a) => a.startsWith(`--${n}=`)) || '').split('=')[1]
const dry = process.argv.includes('--dry-run')
if (!url || !key) { console.error('Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY'); process.exit(1) }

const ROLE = { kam: 'Key Account Manager', rsm: 'Regional Sales Manager', channel_head: 'Channel Head', director: 'Director', admin: 'Admin', viewer: 'Viewer' }
const lc = (s) => String(s || '').trim().toLowerCase()

// 12 characters, always upper + lower + digits, no look-alikes (0/O, 1/l/I).
function tempPassword() {
  const U = 'ABCDEFGHJKMNPQRSTUVWXYZ', L = 'abcdefghjkmnpqrstuvwxyz', D = '23456789'
  const pick = (s) => s[randomInt(s.length)]
  const body = [pick(U), pick(L), pick(L), pick(L), pick(D), pick(D), pick(D)]
  for (let i = body.length; i < 9; i++) body.push(pick(U + L + D))
  for (let i = body.length - 1; i > 0; i--) { const j = randomInt(i + 1); [body[i], body[j]] = [body[j], body[i]] }
  return 'Acs' + body.join('')
}

const admin = createClient(url, key, { auth: { persistSession: false } })
const { data: roster, error: rErr } = await admin.from('org_roster').select('email, full_name, position, role, team, area, supervisor_email, active')
if (rErr) throw rErr
const { data: profiles, error: pErr } = await admin.from('user_profiles').select('id, email, role, active, read_only')
if (pErr) throw pErr
const users = []
for (let page = 1; ; page++) {
  const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 1000 })
  if (error) throw error
  users.push(...data.users)
  if (data.users.length < 1000) break
}
const authBy = new Map(users.map((u) => [lc(u.email), u]))
const profBy = new Map(profiles.map((p) => [lc(p.email), p]))
const people = roster.filter((r) => r.active)
const byEmail = new Map(people.map((r) => [lc(r.email), r]))

// Whose password to reset
const emails = arg('emails') ? arg('emails').split(',').map(lc) : null
const rolesArg = arg('roles') || 'kam'
const want = (r) => r.role !== 'admin' && (emails ? emails.includes(lc(r.email))
  : rolesArg === 'all-but-admins' ? true : rolesArg.split(',').includes(r.role))

// 1. Check every login and report what would stop a sign-in (no passwords printed)
console.log(`\n${people.length} active on the roster, ${users.length} logins in Supabase Auth\n`)
const problems = []
for (const r of people) {
  const u = authBy.get(lc(r.email)), p = profBy.get(lc(r.email))
  const issues = []
  if (!u) issues.push('NO LOGIN')
  else {
    if (!u.email_confirmed_at) issues.push('email not confirmed')
    if (u.banned_until && new Date(u.banned_until) > new Date()) issues.push(`banned until ${u.banned_until}`)
    if (u.email !== lc(u.email)) issues.push('login email has capitals')
    if (!p) issues.push('no app profile (not synced to roster)')
    else if (!p.active) issues.push('profile inactive')
  }
  const last = u?.last_sign_in_at ? u.last_sign_in_at.slice(0, 10) : 'never'
  if (issues.length) problems.push(r.email)
  console.log(`${issues.length ? 'PROBLEM' : 'ok     '}  ${r.role.padEnd(12)} ${r.email.padEnd(42)} last sign-in: ${last.padEnd(10)} ${issues.join('; ')}`)
}
const strays = users.filter((u) => !byEmail.has(lc(u.email)))
for (const u of strays) console.log(`note     login not on the active roster: ${u.email}`)
console.log(`\n${problems.length} with a problem.`)
if (dry) { console.log('Dry run: nothing changed. Run again without --dry-run to fix and reset.'); process.exit(0) }

// 2. Fix and reset
const pw = new Map()
for (const r of people.filter(want)) {
  const password = tempPassword()
  const u = authBy.get(lc(r.email))
  let error
  try {
    ({ error } = u
      ? await admin.auth.admin.updateUserById(u.id, { password, email_confirm: true, ban_duration: 'none' })
      : await admin.auth.admin.createUser({ email: lc(r.email), password, email_confirm: true, user_metadata: { full_name: r.full_name } }))
  } catch (e) { error = e }
  if (error) { console.error('FAILED', r.email, error.message); continue }
  pw.set(lc(r.email), password)
  console.log(`${u ? 'reset  ' : 'created'}  ${r.email}`)
}
// New logins pick up role, team and superior from the roster
const { error: sErr } = await admin.rpc('sync_profiles_from_roster')
if (sErr) console.error('Roster sync failed (run "Sync from roster" in the app):', sErr.message)

// 3. Excel file, grouped by RSM, plus Leadership & Admins
const F = { name: 'Arial', sz: 10 }
const S = {
  title: { font: { ...F, sz: 16, bold: true } }, sub: { font: { ...F, sz: 9, color: { rgb: '6E6E73' } } },
  warn: { font: { ...F, sz: 9, bold: true, color: { rgb: '8A6A00' } } },
  head: { font: { ...F, sz: 9, bold: true, color: { rgb: 'FFFFFF' } }, fill: { fgColor: { rgb: '1D1D1F' } }, alignment: { vertical: 'center' } },
  group: { font: { ...F, sz: 11, bold: true, color: { rgb: '0A5CC2' } }, fill: { fgColor: { rgb: 'EEF4FC' } } },
  cell: { font: F, border: { bottom: { style: 'thin', color: { rgb: 'D2D2D7' } } } },
  email: { font: { ...F, color: { rgb: '0A5CC2' } }, border: { bottom: { style: 'thin', color: { rgb: 'D2D2D7' } } } },
  pw: { font: { name: 'Courier New', sz: 11, bold: true }, fill: { fgColor: { rgb: 'FFF8D6' } }, border: { bottom: { style: 'thin', color: { rgb: 'E6D9A0' } } } },
  muted: { font: { ...F, color: { rgb: '6E6E73' } }, border: { bottom: { style: 'thin', color: { rgb: 'D2D2D7' } } } },
}
const HEAD = ['#', 'Name', 'Email (sign-in)', 'Temporary password', 'Position', 'App role', 'Area', 'Reports to']
const nameOf = (e) => byEmail.get(lc(e))?.full_name || ''
const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Manila' })
function sheet(title, groups) {
  const rows = [[{ v: title, s: S.title }], [{ v: `Generated ${today}. Passwords set by scripts/reset-passwords.mjs. "Unchanged" means that person keeps their current password.`, s: S.sub }],
    [{ v: 'Confidential: anyone with this file can sign in as these users. Hand each password out privately, then delete this file.', s: S.warn }], HEAD.map((h) => ({ v: h, s: S.head }))]
  let n = 0
  for (const [label, list] of groups) {
    rows.push(HEAD.map((_, i) => ({ v: i === 0 ? label : '', s: S.group })))
    for (const r of list) {
      const p = pw.get(lc(r.email))
      rows.push([++n, r.full_name, lc(r.email), p || 'Unchanged', r.position || '', ROLE[r.role] || r.role, r.area || '', nameOf(r.supervisor_email)]
        .map((v, i) => ({ v, s: i === 2 ? S.email : i === 3 ? (p ? S.pw : S.muted) : S.cell })))
    }
    rows.push([])
  }
  const ws = XLSX.utils.aoa_to_sheet(rows)
  ws['!cols'] = [5, 30, 38, 20, 34, 22, 16, 26].map((wch) => ({ wch }))
  ws['!freeze'] = { xSplit: 0, ySplit: 4 }
  return ws
}
const order = ['NCR', 'NL-CL-SL', 'Vis-Min']
const rsms = people.filter((r) => r.role === 'rsm').sort((a, b) => (order.indexOf(a.team) + 9) % 9 - (order.indexOf(b.team) + 9) % 9)
const byName = (a, b) => a.full_name.localeCompare(b.full_name)
const groups = rsms.map((rs) => [`${rs.team} TEAM  ·  RSM: ${rs.full_name}`, [rs, ...people.filter((r) => lc(r.supervisor_email) === lc(rs.email) && r.role !== 'rsm').sort(byName)]])
const placed = new Set(groups.flatMap(([, l]) => l.map((r) => lc(r.email))))
const lead = people.filter((r) => ['director', 'channel_head'].includes(r.role)).sort((a, b) => (a.role === 'director' ? -1 : 1))
const admins = people.filter((r) => r.role === 'admin').sort(byName)
const others = people.filter((r) => !placed.has(lc(r.email)) && !lead.includes(r) && !admins.includes(r))
if (others.length) groups.push(['OTHERS (not under an RSM, including test accounts)', others.sort(byName)])
const wb = XLSX.utils.book_new()
XLSX.utils.book_append_sheet(wb, sheet('ACS Sales Operations · Logins by Regional Sales Manager', groups), 'Users by RSM')
XLSX.utils.book_append_sheet(wb, sheet('ACS Sales Operations · Leadership and Admins', [['LEADERSHIP', lead], ['ADMINS (two-step login; passwords not reset here)', admins]]), 'Leadership & Admins')
mkdirSync('Presentation and Quotation', { recursive: true })
const file = `Presentation and Quotation/ACS Temporary Passwords ${today}.xlsx`
XLSX.writeFile(wb, file)
console.log(`\n${pw.size} temporary passwords set. Wrote "${file}".`)
console.log('Share each password privately, ask users to change it under Account, then delete the file.')
