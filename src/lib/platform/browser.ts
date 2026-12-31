import { createDataClient } from '@/lib/platform/data'

export type AuthUser = { id: string; email: string; name: string }
export type Session = { user: AuthUser }
type Listener = (event: string, session: Session | null) => void
async function authCall(path: string, body?: object) {
  try {
    const response = await fetch(`/api/auth/${path}`, { method: body ? 'POST' : 'GET',
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined, credentials: 'same-origin', cache: 'no-store' })
    const data = await response.json()
    return response.ok ? { data, error: null } : { data: null, error: { message: data.error || 'Authentication failed.' } }
  } catch { return { data: null, error: { message: 'Could not reach Amountly. Try again.' } } }
}
function sessionFrom(data: { user?: Partial<AuthUser> & {emailVerified?: boolean} } | null): Session | null {
  const user = data?.user
  if (!user || user.emailVerified !== true || typeof user.id !== 'string' || !user.id || typeof user.email !== 'string') return null
  return { user: { id: user.id, email: user.email, name: typeof user.name === 'string' ? user.name : '' } }
}
async function readSession() {
  const result = await authCall('get-session')
  return { data: { session: sessionFrom(result.data) }, error: result.error }
}
export function createRenderBrowserClient() {
  // The client owns its listeners and transport. Only a change marker crosses
  // tabs; every receiving tab independently revalidates its HttpOnly session.
  const listeners = new Set<Listener>()
  let revision = 0, knownUser: string | null | undefined
  let channel: BroadcastChannel | undefined
  const emit = (event: string, session: Session | null) => {
    knownUser = session?.user.id ?? null
    listeners.forEach(listener => listener(event, session))
  }
  const getSession = async () => {
    const version = revision, result = await readSession()
    if (version === revision && !result.error) knownUser = result.data.session?.user.id ?? null
    return result
  }
  const notify = async (event: string) => {
    const version = ++revision, result = await readSession()
    if (version === revision) emit(result.data.session ? event : 'SIGNED_OUT', result.data.session)
    return result.data
  }
  const refreshFromOtherTab = async () => {
    const version = ++revision
    // Invalidate pending private reads immediately, before checking the cookie.
    emit('SIGNED_OUT', null)
    const result = await readSession()
    if (version === revision && result.data.session) emit('SIGNED_IN', result.data.session)
  }
  const checkOnFocus = async () => {
    const version = revision, result = await readSession()
    if (version !== revision || result.error) return
    if (knownUser !== undefined && knownUser !== (result.data.session?.user.id ?? null)) {
      revision++; emit('SIGNED_OUT', null)
      if (result.data.session) emit('SIGNED_IN', result.data.session)
    }
  }
  const watchTabs = () => {
    if (typeof window === 'undefined') return
    if (typeof BroadcastChannel !== 'undefined') {
      channel = new BroadcastChannel('amountly-auth-state')
      channel.onmessage = message => { if (message.data === 'changed') void refreshFromOtherTab() }
    }
    window.addEventListener('focus', checkOnFocus)
    window.addEventListener('pageshow', checkOnFocus)
  }
  const stopWatchingTabs = () => {
    channel?.close(); channel = undefined; revision++
    if (typeof window !== 'undefined') {
      window.removeEventListener('focus', checkOnFocus)
      window.removeEventListener('pageshow', checkOnFocus)
    }
  }
  const rest = createDataClient((path, init) => fetch('/api/data/' + path, { ...init, credentials: 'same-origin' }))
  const auth = {
    getSession,
    getUser: async () => { const result = await getSession(); return { data: { user: result.data.session?.user ?? null }, error: result.error } },
    onAuthStateChange: (listener: Listener) => {
      if (!listeners.size) watchTabs()
      listeners.add(listener)
      return { data: { subscription: { unsubscribe: () => { listeners.delete(listener); if (!listeners.size) stopWatchingTabs() } } } }
    },
    signInWithPassword: async (body: { email: string; password: string }) => {
      const result = await authCall('sign-in/email', body)
      if (!result.error) { channel?.postMessage('changed'); await notify('SIGNED_IN') }
      return { error: result.error }
    },
    signUp: async (input: { email: string; password: string; name: string }) => {
      const result = await authCall('sign-up/email', { email: input.email, password: input.password, name: input.name })
      return { error: result.error }
    },
    verifyOtp: async (input: { email: string; token: string }) => {
      if (!input.email || !input.token) return { data: { session: null }, error: { message: 'Request a new verification code and enter it here.' } }
      const result = await authCall('email-otp/verify-email', { email: input.email, otp: input.token })
      if (!result.error) channel?.postMessage('changed')
      const data = result.error ? { session: null } : await notify('SIGNED_IN')
      return { data, error: result.error }
    },
    resend: ({ email }: { email: string }) => authCall('email-otp/send-verification-otp', { email, type: 'email-verification' }),
    signOut: async () => {
      const result = await authCall('sign-out', {})
      if (!result.error) { revision++; emit('SIGNED_OUT', null); channel?.postMessage('changed') }
      return result
    },
  }
  return Object.assign(rest, { auth })
}

let browserClient: ReturnType<typeof createRenderBrowserClient> | undefined
export function getBrowserClient() {
  return browserClient ??= createRenderBrowserClient()
}

export const changeRenderPassword = (currentPassword: string, newPassword: string) => authCall('change-password', { currentPassword, newPassword, revokeOtherSessions: true })
export const requestPasswordReset = (email: string) => authCall('email-otp/request-password-reset', { email })
export const resetPassword = (email: string, otp: string, password: string) => authCall('email-otp/reset-password', { email, otp, password })
