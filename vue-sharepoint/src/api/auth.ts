import { session } from '../runtime.ts'
import { updateProfile } from '../domain/access.ts'
import { asApiError } from '../domain/errors.ts'
import type { UserProfileUpdate } from '../types/index.ts'

export async function fetchCurrentUser() {
  return {data:{success:true,data:(await session()).user}}
}
export async function updateCurrentUser(input:UserProfileUpdate) {
  try {
    return {data:{success:true,data:await updateProfile(await session(),input)}}
  } catch(error) { throw asApiError(error) }
}
export async function logoutSession() {
  // Only local UI state is cleared. Windows authentication belongs to SharePoint.
  return {data:{success:true}}
}
