import { reportClient } from '@/lib/platform/report-client'
import { AiHttpError } from '@/lib/ai/server'
import type { NextApiRequest, NextApiResponse } from 'next'
import { z } from 'zod/v3'
import { AccountType, Capability, Role } from '@/types/enums'
import { hasCapability } from '@/lib/capabilities'
import { loadWorkspaceReport, ReportLimitError, workspaceReportQuery } from '@/lib/workspace-report'

const profileSchema = z.object({ account_type:z.nativeEnum(AccountType),role:z.nativeEnum(Role),is_active:z.literal(true),organization_id:z.string().uuid().nullable() })
export const config = { api: { bodyParser:false } }

export default async function handler(request:NextApiRequest,response:NextApiResponse) {
  response.setHeader('Cache-Control','private, no-store')
  response.setHeader('X-Content-Type-Options','nosniff')
  const fail = (status:number) => response.status(status).json({error:status === 401 ? 'Sign in to download reports.'
    : status === 413 ? 'This report exceeds the download limit. No partial file was generated.' : 'Could not download this report.'})
  if (request.method !== 'GET') { response.setHeader('Allow','GET'); return fail(405) }
  const query = workspaceReportQuery.safeParse(request.query)
  if (!query.success) return fail(400)
  try {
    const client = await reportClient(request,response)
    const {data:identity,error:authError}=await client.auth.getUser()
    if (authError || !identity.user) return fail(401)
    const profile = await client.from('users').select('account_type,role,is_active,organization_id').eq('id',identity.user.id).maybeSingle()
    if (profile.error) return fail(503)
    const actor = profileSchema.safeParse(profile.data)
    if (!actor.success || !hasCapability(actor.data.account_type,actor.data.role,Capability.exportTaxDocuments)) return fail(403)
    const result = await loadWorkspaceReport(client,query.data)
    const current = await reportClient(request,response)
    const check = await current.auth.getUser()
    if (check.error || check.data.user?.id !== identity.user.id) return fail(401)
    const fresh = await current.from('users').select('account_type,role,is_active,organization_id').eq('id',identity.user.id).maybeSingle()
    if (fresh.error || JSON.stringify(profileSchema.parse(fresh.data))!==JSON.stringify(actor.data)) return fail(403)
    response.setHeader('Content-Type','text/csv; charset=utf-8')
    response.setHeader('Content-Disposition',`attachment; filename="${result.filename}"`)
    return response.status(200).send(result.csv)
  } catch (error) { return fail(error instanceof AiHttpError ? error.status : error instanceof ReportLimitError ? 413 : error instanceof z.ZodError ? 422 : 503) }
}
