const { readdirSync } = require('node:fs')
const { spawnSync } = require('node:child_process')

function run(command, args, environment = {}) {
  const result = spawnSync(command, args, {stdio:'inherit',env:{...process.env,...environment}})
  if (result.error) throw result.error
  if (result.status !== 0) process.exit(result.status ?? 1)
}
const files = readdirSync('tests').filter(name=>name.includes('.test.')).sort()
const bundled = 'receipt-production.test.cjs'
const tests = extension => files.filter(f=>f.endsWith(extension) && f!==bundled).map(f=>'tests/'+f)
const release = process.argv.includes('--release')
if (release) run('npm',['run','lint'])
run(process.execPath,['--test', ...tests('.cjs')])
run(process.execPath,['--import','tsx','--test', ...tests('.ts')])
if (release) {
  for (const script of ['test:security:db','test:upgrade','test:upgrade:incremental']) run('npm',['run',script])
  run('npm',['run','build'], {NEXT_PUBLIC_BACKEND:'render',NEXT_TELEMETRY_DISABLED:'1'})
  run(process.execPath,['--test','tests/'+bundled,'tests/invoice-production.cjs'])
}
