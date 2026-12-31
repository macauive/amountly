// Server-only receipt reads. No service key or caller-supplied URL is used.
import { Pool } from 'pg'
import { requiredSecret } from '@/lib/platform/config'
import { type ReceiptReader } from '@/lib/accountant-packet'

let pool:Pool|undefined
export async function withReceiptReader<T>(identity:{id:string;email:string},deadline:number,work:(reader:ReceiptReader)=>Promise<T>) {
  const checkTime = () => { if (Date.now() > deadline) throw new Error('Receipt export timed out') }
  checkTime()
  pool ??= new Pool({connectionString:requiredSecret('DATA_DATABASE_URL'),max:1,connectionTimeoutMillis:10000})
  const connection = await pool.connect()
  try {
    await connection.query('begin read only')
    await connection.query('set local role authenticated')
    await connection.query("select set_config('request.jwt.claims',$1,true),set_config('statement_timeout','10000',true)",
      [JSON.stringify({sub:identity.id,email:identity.email,role:'authenticated'})])
    const result = await work(async path=>{
      checkTime()
      const receipt = await connection.query('select content_type,contents from amountly_files.receipts where path=$1',[path])
      checkTime()
      if (!receipt.rows[0]) return null
      return {mime:receipt.rows[0].content_type,bytes:receipt.rows[0].contents as Uint8Array}
    })
    await connection.query('commit')
    return result
  } catch (error) {
    await connection.query('rollback').catch(()=>{})
    throw error
  } finally { connection.release() }
}
