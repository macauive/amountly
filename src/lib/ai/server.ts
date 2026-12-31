export class AiHttpError extends Error {
  constructor(public readonly status: number, message: string, public readonly retryAfter?: number) {
    super(message)
  }
}

// Imported only by the server route; no privileged/service-role client is used.
export async function authorizeAiRequest(request: Request) {
  return (await authorizeAiActor(request)).client
}

export async function authorizeAiActor(request: Request) {
  const { clientForIdentity, requireIdentity, validateOrigin } = await import('@/lib/platform/server')
  try {
    validateOrigin(request.headers, request.method !== 'GET')
  } catch (error) {
    if (error instanceof AiHttpError) throw error
    throw new AiHttpError(503, 'AI is temporarily unavailable')
  }
  const identity = await requireIdentity(request.headers)
  const client = await clientForIdentity(identity)
  return { client, userId: identity.id }
}
