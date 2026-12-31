import { readPages } from '@/services/read-pages'
import { getBrowserClient } from '@/lib/platform/browser'
import type { Project, CreateProjectInput, UpdateProjectInput, Task, CreateTaskInput } from '@/types/models'

export interface ProjectFilters {
  userId?: string
  organizationId?: string | null
}

export async function getProjects(filters?: ProjectFilters): Promise<Project[]> {
  const db = getBrowserClient()
  let query = db
    .from('projects')
    .select('*, client:clients(*)')
    .is('archived_at', null)
    .order('created_at', { ascending: false })

  if (filters?.organizationId) {
    query = query.eq('organization_id', filters.organizationId)
  } else if (filters?.userId) {
    query = query.eq('user_id', filters.userId)
  }

  return readPages<Project>(query.order('id'))
}

export async function getProject(id: string): Promise<Project | null> {
  const db = getBrowserClient()
  const { data, error } = await db
    .from('projects')
    .select('*, client:clients(*), tasks(*)')
    .eq('id', id)
    .single()

  if (error) throw error
  return data as Project
}

export async function createProject(input: CreateProjectInput): Promise<Project> {
  const db = getBrowserClient()
  const { data, error } = await db
    .from('projects')
    .insert(input)
    .select()
    .single()

  if (error) throw error
  return data as Project
}

export async function updateProject(id: string, input: UpdateProjectInput): Promise<Project> {
  const db = getBrowserClient()
  const { data, error } = await db
    .from('projects')
    .update(input)
    .eq('id', id)
    .select()
    .single()

  if (error) throw error
  return data as Project
}

export async function archiveProject(id: string): Promise<void> {
  const db = getBrowserClient()
  const { error } = await db
    .from('projects')
    .update({ archived_at: new Date().toISOString() })
    .eq('id', id)
    .select('id')
    .single()

  if (error) throw error
}

// Tasks
export async function getProjectTasks(projectId: string): Promise<Task[]> {
  const db = getBrowserClient()
  const { data, error } = await db
    .from('tasks')
    .select('*')
    .eq('project_id', projectId)
    .order('created_at')

  if (error) throw error
  return data as Task[]
}

export async function createTask(input: CreateTaskInput): Promise<Task> {
  const db = getBrowserClient()
  const { data, error } = await db
    .from('tasks')
    .insert(input)
    .select()
    .single()

  if (error) throw error
  return data as Task
}

export async function deleteTask(id: string): Promise<void> {
  const db = getBrowserClient()
  const { error } = await db
    .from('tasks')
    .delete()
    .eq('id', id)

  if (error) throw error
}
