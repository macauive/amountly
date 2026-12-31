'use client'

import React, { createContext, useContext, useEffect, useRef, useState } from 'react'
import type { Session, AuthUser } from '@/lib/platform/browser'
import { getBrowserClient } from '@/lib/platform/browser'
import { ensureOwnProfile } from '@/services/profile.service'
import type { User, Organization } from '@/types/models'
import { AccountType, Role } from '@/types/enums'

interface AuthState {
  session: Session | null
  authUser: AuthUser | null
  user: User | null
  organization: Organization | null
  isLoading: boolean
  isAuthenticated: boolean
  isProfileReady: boolean
  recoveryPath: string | null
  error: string | null
}

interface AuthContextValue extends AuthState {
  login: (email: string, password: string) => Promise<{ error: string | null }>
  signUp: (email: string, password: string, name: string) => Promise<{ error: string | null; needsVerification: boolean }>
  verifyEmailOtp: (params: { email: string; token: string }) => Promise<{ error: string | null; nextPath: string }>
  resendVerification: (email: string) => Promise<{ error: string | null }>
  logout: () => Promise<void>
  setAccountType: (accountType: AccountType) => Promise<{ error: string | null }>
  createOrganization: (name: string) => Promise<{ error: string | null }>
  refreshUser: () => Promise<void>
}

const AuthContext = createContext<AuthContextValue | null>(null)

function mapUser(data: Record<string, unknown>): User {
  return {
    ...data,
    role: data.role as Role,
    account_type: data.account_type as AccountType,
  } as User
}

function getRecoveryPath(user: User | null): string | null {
  if (!user?.account_type) {
    return '/account-type'
  }

  if (user.account_type === AccountType.business && !user.organization_id) {
    return '/onboarding'
  }

  return null
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<AuthState>({
    session: null,
    authUser: null,
    user: null,
    organization: null,
    isLoading: true,
    isAuthenticated: false,
    isProfileReady: false,
    recoveryPath: null,
    error: null,
  })

  const db = getBrowserClient()
  const [locked, setLocked] = useState(false)
  const [signingOut, setSigningOut] = useState(false)
  const authRevision = useRef(0)

  const fetchUserProfile = async (userId: string): Promise<User | null> => {
    const { data, error } = await db
      .from('users')
      .select('*')
      .eq('id', userId)
      .maybeSingle()

    if (error) {
      throw new Error('Could not load your profile. Please try again.')
    }

    return data ? mapUser(data as Record<string, unknown>) : null
  }

  const fetchOrganization = async (organizationId: string): Promise<Organization | null> => {
    const { data, error } = await db
      .from('organizations')
      .select('*')
      .eq('id', organizationId)
      .single()

    if (error || !data) {
      // Organization access can change while a session is open.
      return null
    }

    return data as Organization
  }

  const bootstrapAuthState = async (session: Session | null) => {
    const revision = ++authRevision.current
    try {
      if (!session?.user) {
        setState({
          session: null,
          authUser: null,
          user: null,
          organization: null,
          isLoading: false,
          isAuthenticated: false,
          isProfileReady: false,
          recoveryPath: null,
          error: null,
        })
        return
      }

      const user = await fetchUserProfile(session.user.id)
      if (revision !== authRevision.current) return
      if (user && !user.is_active) {
        await db.auth.signOut()
        setState({ session: null, authUser: null, user: null, organization: null,
          isLoading: false, isAuthenticated: false, isProfileReady: false,
          recoveryPath: null, error: 'This account is inactive. Contact your workspace owner.' })
        return
      }
      let organization: Organization | null = null

      if (user?.organization_id) {
        organization = await fetchOrganization(user.organization_id)
      }

      if (revision !== authRevision.current) return
      const recoveryPath = getRecoveryPath(user)

      setState({
        session,
        authUser: session.user,
        user,
        organization,
        isLoading: false,
        isAuthenticated: Boolean(user) && !recoveryPath,
        isProfileReady: Boolean(user) && !recoveryPath,
        recoveryPath,
        error: user ? null : 'We could not finish loading your profile.',
      })
    } catch (error) {
      if (revision !== authRevision.current) return
      // Show a safe recovery message without logging profile or provider details.
      setState({
        session,
        authUser: session?.user ?? null,
        user: null,
        organization: null,
        isLoading: false,
        isAuthenticated: false,
        isProfileReady: false,
        recoveryPath: null,
        error: 'We could not finish loading your profile.',
      })
    }
  }

  useEffect(() => {
    let active = true
    try { setLocked(localStorage.getItem('amountly.logoutPending') === '1') } catch { /* Storage may be unavailable. */ }
    const syncLock = (event: StorageEvent) => {
      if (event.key !== 'amountly.logoutPending') return
      if (event.newValue === '1') setLocked(true)
      else window.location.replace('/login')
    }
    if (typeof window !== 'undefined') window.addEventListener('storage', syncLock)
    let pending: ReturnType<typeof setTimeout> | undefined
    const initialRevision = authRevision.current
    void db.auth.getSession().then(({ data: { session } }) => {
      if (active && authRevision.current === initialRevision) void bootstrapAuthState(session)
    })

    const { data: { subscription } } = db.auth.onAuthStateChange(
      (event, session) => {
        authRevision.current++
        if (pending) clearTimeout(pending)
        if (event === 'SIGNED_IN' || event === 'INITIAL_SESSION' || event === 'USER_UPDATED' || event === 'PASSWORD_RECOVERY' || event === 'MFA_CHALLENGE_VERIFIED') {
          pending = setTimeout(() => { if (active) void bootstrapAuthState(session) }, 0)
        } else if (event === 'SIGNED_OUT') {
          setState({
            session: null,
            authUser: null,
            user: null,
            organization: null,
            isLoading: false,
            isAuthenticated: false,
            isProfileReady: false,
            recoveryPath: null,
            error: null,
          })
        } else if (event === 'TOKEN_REFRESHED' && session) {
          pending = setTimeout(() => { if (active) void bootstrapAuthState(session) }, 0)
        }
      }
    )

    return () => { if (typeof window !== 'undefined') window.removeEventListener('storage', syncLock); active = false; authRevision.current++; if (pending) clearTimeout(pending); subscription.unsubscribe() }
  }, [])

  const getPostAuthPath = (user: User | null) => getRecoveryPath(user) ?? '/dashboard'

  const login = async (email: string, password: string) => {
    setState(prev => ({ ...prev, isLoading: true, error: null }))

    const { error } = await db.auth.signInWithPassword({
      email,
      password,
    })

    if (error) {
      setState(prev => ({ ...prev, isLoading: false, error: error.message }))
      return { error: error.message }
    }

    return { error: null }
  }

  const signUp = async (email: string, password: string, name: string) => {
    setState(prev => ({ ...prev, isLoading: true, error: null }))

    const { error } = await db.auth.signUp({
      email,
      password,
      name,
    })

    if (error) {
      setState(prev => ({ ...prev, isLoading: false, error: error.message }))
      return { error: error.message, needsVerification: false }
    }

    setState(prev => ({ ...prev, isLoading: false }))
    return { error: null, needsVerification: true }
  }

  const verifyEmailOtp = async ({ email, token }: { email: string; token: string }) => {
    setState(prev => ({ ...prev, isLoading: true, error: null }))

    if (!email || !token) {
      const message = 'Missing verification code.'
      setState(prev => ({ ...prev, isLoading: false, error: message }))
      return { error: message, nextPath: '/verify' }
    }

    const response = await db.auth.verifyOtp({ email, token })

    if (response.error) {
      const message = response.error.message
      setState(prev => ({ ...prev, isLoading: false, error: message }))
      return { error: message, nextPath: '/verify' }
    }

    await bootstrapAuthState(response.data.session ?? null)
    const user = response.data.session?.user?.id
      ? await fetchUserProfile(response.data.session.user.id)
      : null

    return { error: null, nextPath: getPostAuthPath(user) }
  }

  const resendVerification = async (email: string) => {
    const { error } = await db.auth.resend({
      email,
    })

    if (error) {
      return { error: error.message }
    }

    return { error: null }
  }

  const logout = async () => {
    if (signingOut) return
    authRevision.current++
    setLocked(true)
    setSigningOut(true)
    // Only a pending bit crosses tabs. Never persist identity or session data here.
    try { localStorage.setItem('amountly.logoutPending', '1') } catch { /* Keep the in-memory lock. */ }
    try {
      const result = await db.auth.signOut()
      if (result.error) {
        const check = await db.auth.getSession()
        if (check.error || check.data.session) return
      }
      try { localStorage.removeItem('amountly.logoutPending') } catch { /* Storage may be unavailable. */ }
      window.location.replace('/login')
    } catch {
      // Keep all private content unmounted until the user can retry.
    } finally { setSigningOut(false) }
  }

  const setAccountType = async (accountType: AccountType) => {
    if (!state.authUser) {
      return { error: 'Not authenticated' }
    }

    try {
      await ensureOwnProfile(state.authUser, accountType)
    } catch {
      return { error: 'Could not finish setting up your profile. Please try again.' }
    }

    const { error } = await db.rpc('set_own_account_type', {
      account_type_param: accountType,
    })

    if (error) {
      return { error: error.message }
    }

    await refreshUser()
    return { error: null }
  }

  const createOrganization = async (name: string) => {
    if (!state.authUser) {
      return { error: 'Not authenticated' }
    }

    const { data: org, error: orgError } = await db
      .from('organizations')
      .insert({ name })
      .select()
      .single()

    if (orgError || !org) {
      return { error: orgError?.message || 'Failed to create organization' }
    }

    const { error: userError } = await db
      .from('users')
      .update({
        organization_id: org.id,
        role: Role.owner,
      })
      .eq('id', state.authUser.id)

    if (userError) {
      return { error: userError.message }
    }

    await refreshUser()
    return { error: null }
  }

  const refreshUser = async () => {
    const { data: { session } } = await db.auth.getSession()
    await bootstrapAuthState(session)
  }

  if (locked) return <main className="mx-auto max-w-md space-y-4 px-6 py-24">
    <h1 className="text-2xl font-semibold">Workspace locked</h1>
    <p role="alert">{signingOut ? 'Signing out…' : 'Sign-out is unconfirmed. Check your connection and retry before leaving this device.'}</p>
    <button type="button" className="rounded-lg bg-primary px-4 py-3 text-primary-foreground" disabled={signingOut} onClick={logout}>Retry sign-out</button>
  </main>

  return (
    <AuthContext.Provider
      value={{
        ...state,
        login,
        signUp,
        verifyEmailOtp,
        resendVerification,
        logout,
        setAccountType,
        createOrganization,
        refreshUser,
      }}
    >
      {children}
    </AuthContext.Provider>
  )
}

export function useAuth() {
  const context = useContext(AuthContext)
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider')
  }
  return context
}
