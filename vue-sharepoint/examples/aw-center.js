// Bu modülü aynı SharePoint sitesindeki uygulamanızın derlenmiş JS kodundan çağırın.
// Örnek çağrı açıkça yapıldığında bir belge kaydı üretir.
export async function evrakOlustur(integrationId, requestKey, reference) {
  const web = window._spPageContextInfo.webAbsoluteUrl.replace(/\/$/, '')
  const { createNumarator } = await import(web + '/SiteAssets/Numarator/1.0.0/client/numarator.js')
  const numarator = createNumarator(web, integrationId)
  const format = await numarator.format('EVRAK')
  const document = await numarator.generate(format.code, requestKey, { external_reference: reference })
  const check = await numarator.validate(document.document_number)
  return { document, check }
}
