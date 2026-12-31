import type { NextApiRequest } from 'next'
import { nodeHeaders, serverClient } from '@/lib/platform/server'

// Pages API documents use the same verified cookie session and RLS as the app.
export function reportClient(request: NextApiRequest) {
  return serverClient(nodeHeaders(request.headers))
}
