// Disposable Render rehearsal. Use a clean checkout without any .env files.
// All credentials are generated here. Never pass deployed connection details.
const { randomBytes } = require('node:crypto')
const { execFileSync } = require('node:child_process')
const { readdirSync, readFileSync } = require('node:fs')
const { setTimeout: delay } = require('node:timers/promises')
const { Pool, escapeLiteral } = require('pg')

const secret = () => randomBytes(32).toString('hex')
const prefix = 'amountly-test-' + secret().slice(0, 12)
const image = prefix + ':local'
const pgName = prefix + '-pg'
const base = { PATH:process.env.PATH, HOME:process.env.HOME, TMPDIR:'/tmp', LANG:'en_US.UTF-8', NEXT_TELEMETRY_DISABLED:'1' }
const runtime = {
  POSTGREST_JWT_SECRET:secret(), BETTER_AUTH_SECRET:secret(),
  AMOUNTLY_CHATGPT:'enabled', AMOUNTLY_CHATGPT_DCR:'enabled', AMOUNTLY_REVIEW_MODE:'account',
}
const owner = secret(), auth = secret(), data = secret()
const uri = (role, password, host = '127.0.0.1:54399') =>
  'postgresql://' + role + ':' + password + '@' + host + '/render_rehearsal'
const connections = host => ({
  AUTH_DATABASE_URL: uri('amountly_auth_runtime',auth,host),
  DATA_DATABASE_URL: uri('amountly_data_runtime',data,host),
})
const admin = uri('postgres',owner)
const appOrigin = 'https://amountly.local.invalid'
const local = { ...base, ...runtime, ...connections(), RENDER_TEST_ADMIN_URL:admin,
  AMOUNTLY_APP_ORIGIN:'http://127.0.0.1:4191', NODE_ENV:'development', RENDER_TEST_CONTAINER:'true' }

let stage = 'preflight'
const cleanup = []
function docker(args, env = {}) {
  return execFileSync('docker', args, { env:{...base,...env}, encoding:'utf8', stdio:'pipe',
    timeout: 600000, maxBuffer: 8 * 1024 * 1024 }).trim()
}
function serve(name, ports, env, source, args = []) {
  const id = docker(['run','--rm','-d','--network',prefix,'--name',name,'--log-driver','none',
    '-p','127.0.0.1:' + ports, ...Object.keys(env).flatMap(key => ['-e',key]), ...args,source], env)
  cleanup.push(() => docker(['stop','--time','3',id]))
}
async function ready(check) {
  for (let attempt = 0; attempt < 60; attempt++) {
    if (await check()) return
    await delay(500)
  }
  throw Error('Local service unavailable')
}
async function schema(db) {
  async function apply(file) {
    stage = file
    await db.query(readFileSync(file,'utf8'))
  }
  await apply('ops/render/bootstrap.sql')
  await db.query('set search_path=public,extensions')
  for (const file of readdirSync('db/migrations').filter(f => f.endsWith('.sql')).sort()) {
    // Reproduce the baseline table privileges used by the upgrade rehearsals.
    if (file.startsWith('020_')) await db.query('grant select,insert,update,delete on all tables in schema public to authenticated; grant usage,select on all sequences in schema public to authenticated')
    await apply('db/migrations/' + file)
  }
  stage = 'Better Auth schema'
  const { getMigrations } = await import('better-auth/db/migration')
  const { emailOTP } = await import('better-auth/plugins')
  const authDb = new Pool({ connectionString:admin, options:'-c search_path=amountly_auth,pg_catalog', max:1 })
  try {
    const plan = await getMigrations({
      database:authDb, advanced:{ database:{ generateId:'uuid' } }, rateLimit:{ enabled:true, storage:'database' },
      user:{ additionalFields:{ disabled:{type:'boolean',required:false,defaultValue:false}, bannedUntil:{type:'date',required:false} } },
      plugins:[emailOTP({ sendVerificationOTP:async () => { throw Error('No mail in rehearsal') } })],
    })
    await plan.runMigrations()
  } finally { await authDb.end() }
  await db.query('set search_path=amountly_auth,pg_catalog')
  await apply('ops/render/chatgpt-auth.sql')
  await db.query('set search_path=public,extensions')
  for (const file of ['platform','auth-otp-limits','chatgpt-controls','capture-drafts','receipt-storage-quota']) {
    await apply('ops/render/' + file + '.sql')
  }
  // ALTER ROLE accepts only literal passwords. Both values are random, local hex.
  await db.query('alter role amountly_auth_runtime password ' + escapeLiteral(auth))
  await db.query('alter role amountly_data_runtime password ' + escapeLiteral(data))
}
function test(file, env) {
  stage = file
  execFileSync(process.execPath, ['--import','tsx','tests/' + file], { env, stdio:'pipe', timeout:180000 })
  console.log('PASS', file)
}
async function run() {
  if (readdirSync('.').some(name => /^\.env($|\.(local|development|production|test)(\.local)?$)/.test(name))) {
    throw Error('Use a clean checkout')
  }
  if (!docker(['context','inspect','--format','{{.Endpoints.docker.Host}}']).startsWith('unix://')) {
    throw Error('Local Docker required')
  }
  test('chatgpt-dcr-http-local.ts', base)
  stage = 'Docker build'
  docker(['build','-t',image,'.'])
  cleanup.push(() => docker(['image','rm',image]))
  stage = 'PostgreSQL startup'
  docker(['network','create',prefix])
  cleanup.push(() => docker(['network','rm',prefix]))
  serve(pgName,'54399:5432',{ POSTGRES_PASSWORD:owner, POSTGRES_DB:'render_rehearsal' },'postgres:17-bookworm')
  const db = new Pool({ connectionString:admin, max:1, connectionTimeoutMillis:1500 })
  cleanup.push(() => db.end())
  await ready(() => db.query('select 1').then(() => true, () => false))
  await schema(db)
  stage = 'Render startup'
  const internal = connections(pgName + ':5432')
  serve(prefix+'-web','4192:10000',{...runtime,...internal,AMOUNTLY_APP_ORIGIN:appOrigin},image)
  serve(prefix+'-rest','3001:3001',{
    PGRST_DB_URI:internal.DATA_DATABASE_URL, PGRST_JWT_SECRET:runtime.POSTGREST_JWT_SECRET,
    PGRST_SERVER_HOST:'0.0.0.0', PGRST_SERVER_PORT:'3001', PGRST_DB_SCHEMAS:'public',
    PGRST_DB_EXTRA_SEARCH_PATH:'extensions', PGRST_DB_MAX_ROWS:'500', PGRST_OPENAPI_MODE:'disabled', PGRST_DB_CONFIG:'false',
  },image,['--entrypoint','/usr/local/bin/postgrest'])
  await ready(() => fetch('http://127.0.0.1:4192/api/health',{redirect:'error',signal:AbortSignal.timeout(2000)}).then(r => r.ok, () => false))
  for (const file of ['render-backend-local.ts','render-improvements-local.ts','render-auth-local.ts',
    'receipt-render-local.ts','chatgpt-local.ts','solo-accountant-render-local.ts','financial-review-local.cjs','release-local.cjs']) {
    await db.query('delete from amountly_auth."rateLimit"')
    test(file,file === 'chatgpt-local.ts' ? {...local,AMOUNTLY_TEST_APP_ORIGIN:'http://127.0.0.1:4192',AMOUNTLY_APP_ORIGIN:appOrigin} : local)
  }
}
run().catch(() => {
  // Child errors can include connection settings, HTTP bodies or cookie headers.
  console.error('Render rehearsal failed during',stage)
  process.exitCode = 1
}).finally(async () => {
  for (const release of cleanup.reverse()) {
    try { await release() } catch { console.error('Check local resource cleanup for',prefix); process.exitCode = 1 }
  }
})
