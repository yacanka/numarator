import { createNumarator } from '../src/sdk.ts'

// Aynı SharePoint sitesindeki bir uygulamanın çağrı örneği.
// requestKey bir iş kaydına bir kez atanır, ağ hatasında tekrar kullanılır.
export async function evrakOlustur(site:string,integrationId:string,requestKey:string,reference:string) {
  const client = createNumarator(site,integrationId)
  const format = await client.format('EVRAK')
  const document = await client.generate(format.code,requestKey,{external_reference:reference})
  const check = await client.validate(document.document_number)
  return {document,check}
}
