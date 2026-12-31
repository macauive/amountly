import { getBrowserClient } from '@/lib/platform/browser'
import type { User } from '@/types/models'
import { Role } from '@/types/enums'

export async function getTeamMembers(organizationId: string): Promise<User[]> {
  const db = getBrowserClient()
  const { data, error } = await db
    .from('users')
    .select('*')
    .eq('organization_id', organizationId)
    .order('name')

  if (error) throw error
  return data as User[]
}

export async function updateMemberRole(userId: string, role: Role): Promise<User> {
  const db = getBrowserClient()
  const { data, error } = await db
    .from('users')
    .update({ role })
    .eq('id', userId)
    .select()
    .single()

  if (error) throw error
  return data as User
}

export async function removeMember(userId: string): Promise<void> {
  const db = getBrowserClient()
  const { error } = await db
    .from('users')
    .update({ organization_id: null, role: Role.member })
    .eq('id', userId)

  if (error) throw error
}
