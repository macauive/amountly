// Run against the actual standalone Pages API bundle. The test loads both
// the invoice component and the traced PDF renderer with the bundle's React.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

test('standalone invoice PDF renders with the production React runtime', async () => {
  const root = path.resolve(process.env.AMOUNTLY_STANDALONE_ROOT || '.next/standalone')
  const entry = 'server/pages/api/invoices/[id]/pdf.js'
  const file = path.join(root,'.next',entry)
  const original = process.cwd()
  process.chdir(root)
  try {
    const source = fs.readFileSync(file,'utf8')
    const route = await require(file)
    assert.equal(typeof route.default,'function')
    const runtime = require(path.join(root,'.next/server/chunks/[turbopack]_runtime.js'))(entry)
    // Like receipt-production, find module IDs by content, independent of
    // generated chunk names and minified export names.
    let renderer, component
    for (const [,chunk] of source.matchAll(/R\.c\("([^"]+)"\)/g)) {
      const entries = require(path.join(root,'.next',chunk))
      for (let i=1;i<entries.length;i++) {
        if (typeof entries[i] !== 'function') continue
        const body=entries[i].toString()
        if (body.includes('@react-pdf/renderer')) renderer=await runtime.m(entries[i-1]).exports
        if (body.includes('Balance due')) component=await runtime.m(entries[i-1]).exports
      }
    }
    const components=Object.values(component).filter(value=>typeof value==='function')
    assert.equal(components.length,1)
    const invoice={invoice_number:'SAMPLE',client:{name:'Sample studio'},currency:'USD',subtotal:25,
      tax_rate:0,tax_amount:0,total:25,balance_due:15,amount_paid:10,status:'SENT',
      issue_date:'2026-12-01',due_date:'2026-12-31',
      line_items:[{id:'1',description:'Sample work',quantity:1,rate:25,amount:25}]}
    const bytes=await renderer.renderToBuffer(components[0]({invoice,organization:null}))
    assert.equal(bytes.subarray(0,5).toString(),'%PDF-')
    assert.match(bytes.subarray(-32).toString(),/%%EOF\s*$/)
  } finally { process.chdir(original) }
})
