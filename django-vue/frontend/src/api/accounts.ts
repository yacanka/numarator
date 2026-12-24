import { apiClient } from './client'
import type { ApiResponse, PaginatedResponse, Role, User } from '@/types'

export interface Account extends User {
  is_active: boolean
  last_login: string | null
}

export interface Invitation {
  id: string
  email: string
  role: Role
  created_at: string
  expires_at: string
  accepted_at: string | null
  revoked_at: string | null
}

interface Registration {
  token: string
  username: string
  first_name: string
  last_name: string
  password: string
}

export interface RoleValues {
  name: string
  permissions: string[]
}

export interface AccessRole extends RoleValues {
  code: string
  is_default: boolean
  user_count: number
  invite_count: number
}

export interface RoleCatalog {
  roles: AccessRole[]
  grants: Record<string, string>
  requires: Record<string, string[]>
}

export const accountsApi = {
  roles: () => apiClient.get<ApiResponse<RoleCatalog>>('/roles/'),
  createRole: (values: RoleValues) => apiClient.post('/roles/', values),
  updateRole: (code: string, values: RoleValues) => apiClient.patch(`/roles/${code}/`, values),
  removeRole: (code: string, replacement?: string) =>
    apiClient.delete(`/roles/${code}/`, { params: { replacement } }),
  users: (page: number, search: string) =>
    apiClient.get<PaginatedResponse<Account>>('/users/', { params: { page, search } }),
  remove: (id: number) => apiClient.delete<void>(`/users/${id}/`),
  update: (id: number, values: Partial<Pick<Account, 'is_active' | 'role'>>) =>
    apiClient.patch<ApiResponse<Account>>(`/users/${id}/`, values),
  invitations: (page: number) =>
    apiClient.get<PaginatedResponse<Invitation>>('/invitations/', { params: { page } }),
  invite: (email: string, role: Role) =>
    apiClient.post<ApiResponse<Invitation & { token: string }>>('/invitations/', { email, role }),
  revoke: (id: string) => apiClient.post(`/invitations/${id}/revoke/`),
  reveal: (id: string) => apiClient.post<ApiResponse<Invitation & { token: string }>>(`/invitations/${id}/reveal/`),
  register: (values: Registration) => apiClient.post('/auth/register/', values),
}
