# Numaratör 1.3.0 · SharePoint Server 2019

Bu paket klasik bir SharePoint sayfasındaki **Betik Düzenleyicisi** (Script Editor) web bölümünde çalışır. Uygulama, açık SharePoint oturumunu ve sayfanın ait olduğu web sitesini kullanır. Liste kurulumu ve kabul sınaması ayrı onay ister.

## Dağıtımdan önce

- Hedef sitede HTTPS, klasik sayfa, Betik Düzenleyicisi ve `SiteAssets` kitaplığının kullanılabildiğini doğrulayın. Güncel bir Edge veya Chrome sürümüyle çalışın. Sayfanın JavaScript modüllerini, CSS dosyalarını ve aynı kaynaktaki Web Worker dosyalarını yükleyebildiğini kontrol edin.
- Sayfa ve uygulama dosyaları için kullanıcılara okuma izni verin. Bu dosyaları değiştirebilen kişiler kullanıcıların oturumuyla kod çalıştırabileceği için yazma erişimini dağıtım sorumlularıyla sınırlayın.
- Önce bir deneme sitesinde kurun. Mevcut bir dağıtımı değiştiriyorsanız sayfanın önceki sürümünü, çalışan betik parçasını ve mevcut uygulama dosyalarının yedeğini saklayın. Liste verileri, dosya ekleri ve izinler için geri yüklenebilir yedek bulunduğunu doğrulayın.
- Kurulumu yapacak hesap sayfayı düzenleyebilmeli, dosyaları yükleyebilmeli, liste oluşturabilmeli ve izinleri yönetebilmelidir. Kurum ilkesi betik çalıştırmayı engelliyorsa site yöneticisinden onaylı dağıtım yolunu öğrenin.

## Paketi doğrulama

Derleme makinesinde `vue-sharepoint` klasöründe `npm ci` ve `npm run build` komutlarıyla ZIP ve özet dosyası oluşturulur. Hazır ZIP ile dağıtım yapan kişinin Node.js kurması gerekmez.

PowerShell'de ZIP ile birlikte verilen `.sha256` dosyasını güvenilir dağıtım kaydındaki özetle karşılaştırın. Aşağıdaki komutları iki dosyanın bulunduğu klasörde çalıştırın.

```powershell
$zip = 'Numarator_SP2019_v1.3.0.zip'
$expected = ((Get-Content -Raw -LiteralPath "$zip.sha256") -split '\s+')[0]
if ((Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash -ne $expected) {
  throw 'Paket özeti uyuşmuyor.'
}
Expand-Archive -LiteralPath $zip -DestinationPath '.\Numarator-1.3.0'
```

ZIP içindeki `SHA256SUMS.txt` her dosyanın SHA-256 özetini içerir. Dosya adlarının ve içeriklerin korunduğunu açılan klasörde doğrulayabilirsiniz. Özet dosyası kendisini kapsamaz.

## Klasik sayfaya ekleme

1. Arşivdeki `SiteAssets/Numarator/` klasörünü alt klasörleriyle birlikte hedef sitenin `SiteAssets` kitaplığına yükleyin. Örneğin hedef sitenin yolu `/sites/arsiv` ise uygulama dosyası `/sites/arsiv/SiteAssets/Numarator/numarator.js` olmalıdır. Sürüm klasörü eklemeyin.
2. Kitaplıkta teslim veya onay süreci varsa tamamlayın. Okuma yetkili bir hesapla `numarator.js` ve Excel raporları için `assets/` altındaki Worker dosyasına erişimi doğrulayın. `client/numarator.js` diğer uygulamalara yönelik ayrı istemcidir.
3. Aynı sitede Numaratör için bir klasik sayfa açın veya oluşturun. Sayfayı düzenleyin, **Betik Düzenleyicisi** web bölümünü bir kez ekleyin ve **Kod parçasını düzenle** seçeneğini açın.
4. ZIP kökündeki `Script-Editor.txt` dosyasını UTF-8 metin olarak açın. İçeriğinin tamamını yapıştırıp kaydedin. `ScriptEditor.html` aynı kodu içerir. Sayfaya yalnızca birini ekleyin. Sayfanın teslim veya yayımlama işlemlerini tamamlayın. Kullanıcıları bu sayfaya yönlendirin. `index.html` dosyasını doğrudan açmak SharePoint sayfa bağlamını sağlamaz.
5. Sayfayı yenileyin. Yükleyici adresi `window._spPageContextInfo.webAbsoluteUrl` değerinden alır ve sayfayla aynı protokol, sunucu adı ve bağlantı noktasını gerektirir. Hedef adres HTTPS olmalıdır. Sayfanın URL'sine `#/system` ekleyerek **Sistem durumu** ekranını açın.

## Tam sayfa ve yönetici erişimi

Numaratör sayfanın tamamını kaplar. Sayfada geri dönüş düğmesi veya kapatma kısayolu bulunmaz. Esc yalnızca iç menü ve pencereleri kapatır. Tarayıcının adres çubuğu ve yetki denetimleri korunur. Sayfayı güncellemek için site yöneticisi sayfa kitaplığından düzenleme moduna girer. Betik, klasik düzenleme alanları etkin olduğunda uygulamayı başlatmaz. İlk dağıtımdan önce ayrı bir deneme sayfasında düzenleme ve sürüm geri yükleme yolunu doğrulayın.

## Mevcut kurulumu güncelleme

**1.2.0 veya 1.2.1 kurulumu yarıda kaldıysa** mevcut listeleri, grupları ve kayıtları koruyun. Sayfayı, uygulama dosyalarını, verileri ve izinleri yedekleyin. Yazmaları durdurun. Aynı sitede `SiteAssets/Numarator/` içeriğini ve mevcut Betik Düzenleyicisi içindeki kodu aynı ZIP'ten güncelleyin. İlk kurulum hesabıyla sayfayı `#/system` adresinde yenileyin. **Yeniden denetle** sonrasında yalnızca **Eksik** öğeler varsa **KUR** yazıp **Kurulumu başlat** seçeneğini kullanın. **Hazır** görünüyorsa yeniden kurulum gerekmez. **Uyarı** varsa önce ilgili satırı inceleyin.

**Profil erişimi.** KUR işlemi eski `NUM_Test_Profiles` listesinde yalnızca `ReadSecurity` değerini 2'den 1'e geçirir. Listeye erişimi olan kullanıcılar tüm profillerdeki ad, soyad ve e-posta bilgilerini okuyabilir. `WriteSecurity` değeri 2 kalır. Normal kullanıcılar yalnızca kendi profilini düzenleyebilir. Kurulum ayarı yeniden okuyup doğrular, eksik sütunları ve ilişkileri ekler ve eksik grup izinlerini tamamlar. Kayıt içeren listede zorunlu sütun veya izin eksikse işlem durur.

**HTTP 200 ve uyarı.** Kurulum durduğunda uygulama durumu yeniden okur. Bir GET isteğinin 200 dönmesi eksik sütun veya izin bulunmasıyla uyumludur. Denetim sonucunun ilk satırındaki işlem adını ve ilgili POST yanıtını kontrol edin. Yazma sonucu belirsizse tekrar KUR çalıştırmadan önce **Yeniden denetle** ile durumu doğrulayın. Liste veya grupları silmeyin.

### 1.1.x veya 1.2.x sürümünden şema 3'e geçiş

1. Entegrasyonların yazmalarını durdurun. Önceki sürümde bekleyen işlemleri tamamlayın, eski sekmeleri kapatın. Listeleri, izinleri ve uygulama dosyalarını birlikte yedekleyin.
2. Uygulamayı, istemci modülünü ve klasik sayfa betiğini aynı ZIP'ten güncelleyin. İlk kurulum hesabıyla `#/system` adresine girin ve **Yeniden denetle** seçeneğini kullanın.
3. **KUR** yazarak kurulumu tamamlayın. Şema 3 için `NUM_Test_SavedLists` ve `NUM_Test_DocumentStatuses` listeleri ve dört sistem durumu oluşturulur. Kişisel listelerde okuma ve yazma yalnızca kendi öğelerine ayarlanır. Başarısız denetim varsa önce sebebini giderin. Kesintide aynı hesapla devam edin.
4. **İlişkileri denetle** çalıştırın. İki ayrı kullanıcıyla kişisel listelerin ayrılığını, eski belge durumlarını ve Excel raporunu doğrulayın. Eski istemcileri çalıştırmayın. Geri dönüş gerekiyorsa listeleri ve uygulamayı aynı yedekten geri yükleyin.

### 1.0.x sürümünden şema yükseltmesi

1. **1.0.x sürümünden geçerken** önce mevcut uygulamada bekleyen üretim ve rol eşitleme işlemlerini tamamlayın. Listeleri, izinleri, eski betiği ve uygulama klasörünü yedekleyin. Yükseltmeyi önce test kopyasında deneyin. Büyük listelerde indeks veya Lookup eklenmesi çiftlik eşiklerine takılırsa SharePoint yöneticisiyle bakım zamanı planlayın.
2. Eski sekmeleri kapatın ve entegrasyonlar dahil bütün yazmaları durdurun. Yeni dosyaları doğrudan `SiteAssets/Numarator/` içine yükleyin. Aynı ZIP'in `ScriptEditor.html` içeriğini kullanın. İstemci adresi `SiteAssets/Numarator/client/numarator.js` olmalıdır.
3. İlk kurulumu yapan hesapla `#/system` adresine girin. **KUR** eksik sütunları ve rol kayıtlarını oluşturur, bağlantıları eski verilerden doldurur ve kayıtları yeniden doğrular. Liste öğelerinin başlıkları okunabilir adlara dönüşür. Yükseltme sırasında SharePoint değişiklik tarihi ve düzenleyen kişi alanlarını güncelleyebilir. Eski kayıtlar silinmez. Büyük arşivlerde pencereyi açık tutun.
4. Bağlantı kesilirse aynı hesapla denetimi yenileyip **KUR** ile devam edin. Tutarsız UUID, yanlış hedef, bekleyen işlem veya yetki hatasında yazmaları açmayın. Bildirilen kaydı ve yedeği inceleyin. Geçiş kısmen tamamlanmış olabilir.
5. **İlişkileri denetle** ve **TEST** sonuçlarını kontrol edin. Eski bir belgenin ekini, kullanıcı rollerini ve son sıra değerini kontrol ettikten sonra yeni sürümle erişimi açın. Eski istemciler yeni sütunları güncellemez. Şema yükseltmesinden sonra yalnızca betiği geri almak güvenli bir geri dönüş sağlamaz.

## İlk kurulum ve kabul

1. Site yöneticisi hesabıyla **Yeniden denetle** seçeneğini kullanın. Denetim sonuçlarını inceleyin. İlk kurulumda eksik `NUM_Test_` listeleri, grupları ve izin düzeyi görülebilir. İşaretleri veya izinleri uyuşmayan mevcut nesneler varsa çakışmayı yöneticiyle inceleyin.
2. Kurulum için **KUR** yazıp **Kurulumu başlat** seçeneğini kullanın. Bu işlem eksik liste, alan, dizin, grup, izin düzeyi ve başlangıç kayıtlarını oluşturur. Yeni listelerin izin devralması kesilir. Kurulum hesabı ve site sahipleri tam denetimi korur. `NUM_Test_AddEdit` ekleme ve düzenleme izni verir, silme izni vermez.
3. **Hazır** durumunu doğrulayın. Kurulum kesildiyse aynı hesapla yeniden denetleyin. Gerekirse **Başlangıç kayıtlarını tamamla** seçeneğini kullanın. Beklenmeyen yetkileri veya dolu listelerin yapısını otomatik olarak değiştirmeye çalışmayın.
4. Kabul sınaması için **TEST** yazıp **Sınamayı başlat** seçeneğini kullanın. Bu işlem `NUM_Test_Settings` ve `NUM_Test_Attachments` listelerine kalıcı deneme kayıtları ve küçük bir metin dosyası ekler. Belge numarası üretmeden ETag çakışmasını, anahtar benzersizliğini ve yüklenen dosyanın içeriğini sınar. JSON raporunu indirip sürüm kaydına ekleyin.
5. **Uygulamaya dön** seçeneğini kullanın. **Kullanıcılar** ekranında deneme hesaplarına gerekli rolleri atayın. İzleyici ve operatör hesaplarıyla ayrı oturumlarda sayfaya erişimi, belge işlemlerini ve ek izinlerini sınayın. Deneme sitesinde iki eşzamanlı oturumla numara üretimini, ardından Excel indirmeyi kontrol edin.

## Sorun giderme

| Belirti | Kontrol |
| --- | --- |
| Site bilgisi veya HTTPS hatası | Hedef siteye ait klasik sayfayı doğrudan HTTPS ile açın. Sayfa bağlamındaki web adresini kontrol edin. |
| Uygulama yüklenemedi | Tarayıcı ağ panelinde `numarator.js` isteğinin doğru siteye gittiğini, dosya yerine oturum açma HTML'i dönmediğini, MIME türünü ve okuma izinlerini kontrol edin. Gömülü stilleri de içeren modülün bütünlük özeti betik parçasıyla eşleşmelidir. |
| Excel indirilemiyor | `assets/` altındaki Web Worker dosyasının erişimini ve sayfa ilkesinin bu dosyayı yüklemeye izin verdiğini doğrulayın. |
| Yazma yanıtı alınamadı | Yeni bir numara istemeden önce **Sistem durumu → İşlem kurtarma** bölümünü inceleyin. Başka sekmede süren işlem olmadığını doğrulayın. İşlemi başlatan kişi veya site sahibi **KURTAR** ile kaydedilmemiş planı iptal edebilir ya da hazırlanmış işlemi tamamlayabilir. |
| Ek yükleme kesildi | Önce ek listesini yenileyin. Kayıt görünmüyorsa aynı hesapla aynı belgeye aynı dosyayı seçin. İstemci, bekleyen kaydın adını ve SHA-256 özetini doğrulayarak tamamlamayı dener. |

## Önceki sürüme dönüş

1. Yeni yazma işlemlerini durdurun ve açık sekmeleri kapatmadan önce bekleyen işlemleri denetleyin. Etkin işlemler tamamlanana kadar sürüm değiştirmeyin.
2. Önceki uygulama sürümünün mevcut liste şeması ve verilerle uyumlu olduğunu doğrulayın. Uyumluluk bilinmiyorsa erişimi sınırlı tutup bir yedek üzerinde sınayın.
3. Klasik sayfanın önceki sürümünü geri yükleyin veya önceki ZIP'in `ScriptEditor.html` içeriğini web bölümüne yeniden yapıştırın. Önceki paketin dosyalarını o paketin betiğinde belirtilen konuma geri yükleyin. Sayfayı yayımlayıp yeni bir oturumda **Sistem durumu** denetimini tekrarlayın.
4. İlk kurulumdan vazgeçiyorsanız uygulamayı içermeyen sayfa sürümünü geri yükleyin veya yeni sayfaya erişimi kapatın. Listeleri, ekleri, grupları ve izinleri envantere kaydedin. Bu adımlar veri ve sayaçları geri almaz. Veri kurtarma gerekirse belge kayıtlarını, ekleri ve sıra sayaçlarını birlikte değerlendirerek yetkili yedekleme sorumlusuyla ilerleyin.
