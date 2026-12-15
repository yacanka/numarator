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

export const accountsApi = {
  users: (page: number, search: string) =>
    apiClient.get<PaginatedResponse<Account>>('/users/', { params: { page, search } }),
  update: (id: number, values: Partial<Pick<Account, 'is_active' | 'role'>>) =>
    apiClient.patch<ApiResponse<Account>>(`/users/${id}/`, values),
  invitations: (page: number) =>
    apiClient.get<PaginatedResponse<Invitation>>('/invitations/', { params: { page } }),
  invite: (email: string, role: Role) =>
    apiClient.post<ApiResponse<Invitation & { token: string }>>('/invitations/', { email, role }),
  revoke: (id: string) => apiClient.post(`/invitations/${id}/revoke/`),
  register: (values: Registration) => apiClient.post('/auth/register/', values),
}
