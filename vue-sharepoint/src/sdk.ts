import { SharePointClient } from './sharepoint/client.ts'
import { connect } from './runtime.ts'
import { integrationClient } from './domain/integration.ts'

/** Instantiate once per SharePoint web. The current Windows identity is
 * checked for every call. integrationId is a public configuration identifier. */
export function createNumarator(webUrl:string,integrationId:string) {
  const db = new SharePointClient(webUrl)
  return integrationClient(()=>connect(db),integrationId)
}
export type NumaratorClient = ReturnType<typeof createNumarator>
