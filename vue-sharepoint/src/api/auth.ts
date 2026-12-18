import { session } from '../runtime.ts'
import { updateProfile } from '../domain/access.ts'
import { asApiError } from '../domain/errors.ts'
import { creatorName } from '../files/creator.ts'
import type { User, UserProfileUpdate } from '../types/index.ts'

// Only the UI receives the short name. The session retains SharePoint's full identity.
function profile(user: User) {
  return { ...user, username: creatorName(user.username) ?? '' }
}
export async function fetchCurrentUser() {
  return {data:{success:true,data:profile((await session()).user)}}
}
export async function updateCurrentUser(input:UserProfileUpdate) {
  try {
    return {data:{success:true,data:profile(await updateProfile(await session(),input))}}
  } catch(error) { throw asApiError(error) }
}
export async function logoutSession() {
  // Only local UI state is cleared. Windows authentication belongs to SharePoint.
  return {data:{success:true}}
}
