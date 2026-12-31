// Only for a disposable Render rehearsal on loopback. No deployed targets.
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { hash } = require('bcryptjs')
const { Pool, escapeIdentifier } = require('pg')
const { createDataClient } = require('tsx/cjs/api').require('../src/lib/platform/data.ts', __filename)
const url = new URL(process.env.RENDER_TEST_ADMIN_URL ?? '')
assert.ok(url.protocol === 'postgresql:' && url.host === '127.0.0.1:54399' &&
  url.pathname === '/render_rehearsal' && !url.search && !url.hash, 'Refusing non-local database')
const pool = new Pool({ connectionString: url.href, max: 1, options: '-c request.jwt.claims={"role":"service_role"}' })
const appOrigin = 'http://127.0.0.1:4192'
const origin = 'https://amountly.local.invalid'

async function createUser(email, password) {
  const user = { id: randomUUID(), email, name: 'Synthetic fixture' }
  await pool.query('insert into amountly_auth."user"(id,email,name,"emailVerified","createdAt","updatedAt",disabled) values($1,$2,$3,true,now(),now(),false)', [user.id,email,user.name])
  await pool.query('insert into amountly_auth.account(id,"accountId","providerId","userId",password,"createdAt","updatedAt") values($1,$2::text,\'credential\',$2::uuid,$3,now(),now())', [randomUUID(),user.id,await hash(password,10)])
  return user
}

// Fixtures only. Restrict table names, quote identifiers and bind every value.
async function seed(table, input) {
  assert.ok(['users','clients','invoices','expenses','invoice_payments','invoice_payment_reversals','vendors','vendor_bills','bills'].includes(table))
  const rows = Array.isArray(input) ? input : [input]
  const columns = Object.keys(rows[0])
  const values = []
  const tuples = rows.map(row => {
    assert.deepEqual(Object.keys(row), columns)
    return '(' + columns.map(key => '$' + values.push(row[key])).join(',') + ')'
  })
  const result = await pool.query('insert into public.' + escapeIdentifier(table) + ' (' +
    columns.map(escapeIdentifier).join(',') + ') values ' + tuples.join(',') + ' returning *', values)
  return Array.isArray(input) ? result.rows : result.rows[0]
}

async function setAccess(id, active, role) {
  const result = await pool.query('update public.users set is_active=$1, role=coalesce($2,role) where id=$3',[active,role,id])
  assert.equal(result.rowCount,1)
}
async function expire(id) {
  const result = await pool.query('update amountly_auth.session set "expiresAt"=now()-interval \'1 minute\' where "userId"=$1',[id])
  assert.ok(result.rowCount)
}

function forSession(user, cookie, send = fetch) {
  function api(path, init = {}) {
    assert.ok(path.startsWith('/api/'))
    const headers = new Headers(init.headers)
    headers.set('Cookie',cookie)
    headers.set('Origin',origin)
    return send(appOrigin + path, { ...init, headers, redirect:'error' })
  }
  const client = createDataClient((path,init) => api('/api/data/' + path,init))
  return Object.assign(client, { api, cookie, auth: { getUser: async () => ({data:{user}, error:null}) } })
}
async function login(user, password) {
  // Share no rate-limit state between synthetic sign-ins in this disposable DB.
  await pool.query('delete from amountly_auth."rateLimit" where key like $1', ['%/sign-in/email%'])
  const response = await fetch(appOrigin + '/api/auth/sign-in/email', {
    method:'POST', headers:{ origin,'Content-Type':'application/json' }, redirect:'error',
    body:JSON.stringify({ email:user.email,password }),
  })
  assert.equal(response.status,200)
  const cookie = response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')
  assert.ok(cookie)
  assert.equal((await response.json()).user.id,user.id)
  return forSession(user,cookie)
}
function finish(main) {
  main().catch(error => {
    const location = [...String(error.stack).matchAll(/\/tests\/([\w-]+\.cjs:\d+)/g)].map(m=>m[1]).join(' ')
    console.error('FAIL',location,error.name,typeof error.code === 'string' && /^[A-Z_0-9]+$/.test(error.code) ? error.code : '',
      typeof error.actual === 'number' ? error.actual : '',typeof error.expected === 'number' ? error.expected : '')
    process.exitCode = 1
  }).finally(() => pool.end())
}
module.exports = { appOrigin, origin, createUser, login, seed, setAccess, expire, forSession, finish }
