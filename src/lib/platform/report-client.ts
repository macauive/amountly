import type { SupabaseClient } from '@supabase/supabase-js'
import type { NextApiRequest, NextApiResponse } from 'next'
import { createServerClient, serializeCookieHeader } from '@supabase/ssr'
import { nodeHeaders, serverClient } from '@/lib/platform/server'

// All Pages API documents run with the requesting user's RLS identity.
// The Render branch deliberately has no legacy storage API.
type ReportClient = Pick<SupabaseClient,'from'|'rpc'> & {
  auth: { getUser:()=>Promise<{data:{user:{id:string;email?:string}|null};error:unknown}> }
  storage?:SupabaseClient['storage']
}
export async function reportClient(request:NextApiRequest,response:NextApiResponse):Promise<ReportClient> {
  if (process.env.NEXT_PUBLIC_BACKEND === 'render') {
    const client=await serverClient(nodeHeaders(request.headers))
    // The installed PostgREST versions have distinct private builder members.
    // Adapt only the query entry points. Auth remains structurally checked.
    return client as typeof client & Pick<ReportClient,'from'|'rpc'>
  }
  return createServerClient(process.env.NEXT_PUBLIC_SUPABASE_URL!,process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,{
    global:{fetch:(input,init)=>fetch(input,{...init,signal:AbortSignal.timeout(10000),cache:'no-store'})},
    cookies:{
      getAll:()=>Object.entries(request.cookies).map(([name,value])=>({name,value:value??''})),
      setAll:entries=>{response.setHeader('Set-Cookie',entries.map(({name,value,options})=>serializeCookieHeader(name,value,options)))},
    },
  })
}
