# Numaratör 1.6.1 · SharePoint Server 2019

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
$zip = 'Numarator_SP2019_v1.6.1.zip'
$expected = ((Get-Content -Raw -LiteralPath "$zip.sha256") -split '\s+')[0]
if ((Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash -ne $expected) {
  throw 'Paket özeti uyuşmuyor.'
}
Expand-Archive -LiteralPath $zip -DestinationPath '.\Numarator-1.6.1'
```

ZIP içindeki `SHA256SUMS.txt` her dosyanın SHA-256 özetini içerir. Dosya adlarının ve içeriklerin korunduğunu açılan klasörde doğrulayabilirsiniz. Özet dosyası kendisini kapsamaz.

## Klasik sayfaya ekleme

1. Arşivdeki `SiteAssets/Numarator/` klasörünü alt klasörleriyle birlikte hedef sitenin `SiteAssets` kitaplığına yükleyin. Örneğin hedef sitenin yolu `/sites/arsiv` ise uygulama dosyası `/sites/arsiv/SiteAssets/Numarator/numarator.js` olmalıdır. Sürüm klasörü eklemeyin.
2. Kitaplıkta teslim veya onay süreci varsa tamamlayın. Okuma yetkili bir hesapla `numarator.js` ve Excel raporları için `assets/` altındaki Worker dosyasına erişimi doğrulayın. `client/numarator.js` diğer uygulamalara yönelik ayrı istemcidir.
3. Aynı sitede Numaratör için bir klasik sayfa açın veya oluşturun. Sayfayı düzenleyin, **Betik Düzenleyicisi** web bölümünü bir kez ekleyin ve **Kod parçasını düzenle** seçeneğini açın.
4. ZIP kökündeki `Script-Editor.txt` dosyasını UTF-8 metin olarak açın. İçeriğinin tamamını yapıştırıp kaydedin. `ScriptEditor.html` aynı kodu içerir. Sayfaya yalnızca birini ekleyin. Sayfanın teslim veya yayımlama işlemlerini tamamlayın. Kullanıcıları bu sayfaya yönlendirin. `index.html` dosyasını doğrudan açmak SharePoint sayfa bağlamını sağlamaz.
5. Sayfayı yenileyin. Yükleyici adresi `window._spPageContextInfo.webAbsoluteUrl` değerinden alır ve sayfayla aynı protokol, sunucu adı ve bağlantı noktasını gerektirir. Hedef adres HTTPS olmalıdır. Sayfanın URL'sine `#/system` ekleyerek **Sistem durumu** ekranını açın.

## Görünüm ve yönetici erişimi

Numaratör varsayılan olarak tam ekran açılır. Numaratör yöneticileri **Ayarlar → Yönetici ayarları → Pencere** seçeneğiyle uygulamayı web bölümünde kullanabilir. SharePoint üst çubuğu ve yan menü yeniden kullanılabilir. Web bölümünün yüksekliğini otomatik bırakın. Aynı ayardan **Tam ekran** seçeneğine dönebilirsiniz.

Tercih yalnızca seçimi yapan yöneticinin hesabı ve ilgili site için bu tarayıcıda saklanır. Tarayıcı depolamaya izin vermiyorsa seçim sayfa yenilenene kadar geçerlidir.

Esc yalnızca iç menü ve pencereleri kapatır. Tarayıcının adres çubuğu ve yetki denetimleri korunur. Sayfayı güncellemek için site yöneticisi sayfa kitaplığından düzenleme moduna girer. Betik, klasik düzenleme alanları etkin olduğunda uygulamayı başlatmaz. İlk dağıtımdan önce ayrı bir deneme sayfasında düzenleme ve sürüm geri yükleme yolunu doğrulayın.

### Varsayılan domain

**Ayarlar → Yönetici ayarları → Varsayılan domain** alanına Windows etki alanını yazıp **Domaini kaydet** seçeneğini kullanın. Değer site genelinde geçerlidir. Boş kaydetmek otomatik eklemeyi kapatır. Kurulum veya şema değişikliği gerekmez.

Örneğin varsayılan domain FIRMA ise site sahibi kullanıcı eklerken yalnızca ayse yazabilir. SharePoint hesabı `FIRMA\ayse` olarak çözer. Açıkça girilen farklı bir etki alanı, kullanıcı@firma.example veya tam SharePoint hesabı korunur. Hesap atamaları SharePoint kimliği ve tam oturum adıyla doğrulanır. Aynı kısa adı kullanan hesaplar kullanıcı listesinde SharePoint ID ile ayırt edilir.

Yeni belge numaralarında **Kullanıcı kodu** alanı da kısa adı kullanır. Daha önce üretilmiş numaralar değişmez. Bu alanı kullanan formatların önizlemesini ve varsa dış sistemlerin numara desenlerini yükseltmeden önce kontrol edin.

## Mevcut kurulumu güncelleme

### 1.3.0 kurulumunda liste bağlantılarını etkinleştirme

1. Yazmaları durdurun, bekleyen işlemleri tamamlayın ve siteyi yedekleyin. Önce deneme sitesinde aynı ZIP içindeki `SiteAssets/Numarator/` dosyalarını ve `Script-Editor.txt` içeriğini birlikte güncelleyin.
2. Site sahibi hesabıyla `#/system` ekranını açın. **Yeniden denetle** yazma yapmaz. **Numaratör** eksikse `KUR` ile tamamlayın. Aynı adlı yabancı bir liste veya değiştirilmiş bir bağlantı varsa kurulumu durdurup inceleyin.
3. **Site İçeriği → Numaratör** altında 15 Türkçe bağlantıyı doğrulayın. Bağlantı listesi site sahiplerine tam denetim, `NUM_Test_Admins` grubuna okuma izni verir. Kurulum hesabının bu listeye geçici doğrudan izni kaldırılır. Kurulumu site sahipleri grubundaki veya site koleksiyonu yöneticisi olan bir hesapla yapın.
4. Teknik listeler yerinde kalır ve bağlantılar doğrulandığında gizlenir. Görünürlük değişikliği kesilirse aynı hesapla tekrar denetleyip `KUR` ile sürdürün. Önceki uygulama dosyalarını yüklemek görünürlük değişikliğini geri almaz. Geri dönüşte site sahibi, listelerin önceki görünürlük ayarlarını yedekteki değerlerle karşılaştırmalıdır.
5. Normal kullanıcıyla bağlantı listesinin ve **Sistem ve kurtarma** menüsünün görünmediğini sınayın. Ataması olmayan bir hesap ana sayfada uyarı görmelidir. Yöneticiler dışındaki kullanıcıları doğrudan `#/system` adresine yönlendirmeyin.

### Önceki kurulumlar

**1.2.0 veya 1.2.1 kurulumu yarıda kaldıysa** mevcut listeleri, grupları ve kayıtları koruyun. Sayfayı, uygulama dosyalarını, verileri ve izinleri yedekleyin. Yazmaları durdurun. Aynı sitede `SiteAssets/Numarator/` içeriğini ve mevcut Betik Düzenleyicisi içindeki kodu aynı ZIP'ten güncelleyin. İlk kurulum hesabıyla sayfayı `#/system` adresinde yenileyin. **Yeniden denetle** sonrasında yalnızca **Eksik** öğeler varsa **KUR** yazıp **Kurulumu başlat** seçeneğini kullanın. **Hazır** görünüyorsa yeniden kurulum gerekmez. **Uyarı** varsa önce ilgili satırı inceleyin.

**Profil erişimi.** KUR işlemi eski `NUM_Test_Profiles` listesinde yalnızca `ReadSecurity` değerini 2'den 1'e geçirir. Listeye erişimi olan kullanıcılar tüm profillerdeki ad, soyad ve e-posta bilgilerini okuyabilir. `WriteSecurity` değeri 2 kalır. Normal kullanıcılar yalnızca kendi profilini düzenleyebilir. Kurulum ayarı yeniden okuyup doğrular, eksik sütunları ve ilişkileri ekler ve eksik grup izinlerini tamamlar. Kayıt içeren listede zorunlu sütun veya izin eksikse işlem durur.

**HTTP 200 ve uyarı.** Kurulum durduğunda uygulama durumu yeniden okur. Bir GET isteğinin 200 dönmesi eksik sütun veya izin bulunmasıyla uyumludur. Denetim sonucunun ilk satırındaki işlem adını ve ilgili POST yanıtını kontrol edin. Yazma sonucu belirsizse tekrar KUR çalıştırmadan önce **Yeniden denetle** ile durumu doğrulayın. Liste veya grupları silmeyin.

### SavedLists.NumKey adımında yarım kalan kurulum

**Listeleri ve grupları silmeyin.** `NUM_Test_SavedLists.NumKey` sütunu oluşturulurken
HTTP 500 aldıysanız aşağıdaki adımları aynı sitede uygulayın. **Yeniden denetle**
sonrasında yalnızca eksikler varsa **KUR** mevcut listeleri kullanarak eksik
sütunları, izinleri ve yönetici bağlantılarını tamamlar. Kişisel listelerin
okuma ve düzenleme sınırlarını değiştirmeyin. Yeni `NumKey` sütunu zorunlu ve
dizinlidir. Önceden oluşturulmuş benzersiz dizin korunur. Kayıt içeren bir
listede zorunlu sütun veya izin eksikse kurulumu durdurup uyarıyı inceleyin.

### Şema 2, 3 veya 4'ten şema 5'e geçiş

Eski uygulama ve entegrasyon istemcileri şema 5'te çalışmaz. Şema 3 veya
4'ten yükseltmede yeni liste veya sütun gerekmez. Önceden
numara üretilen formatlar ortak sayacı kullanmaya devam eder.

1. Entegrasyonların yazmalarını durdurun. Önceki sürümde bekleyen işlemleri tamamlayın, eski sekmeleri kapatın. Listeleri, izinleri ve uygulama dosyalarını birlikte yedekleyin.
2. Uygulamayı, istemci modülünü ve klasik sayfa betiğini aynı ZIP'ten güncelleyin. İlk kurulum hesabıyla `#/system` adresine girin ve **Yeniden denetle** seçeneğini kullanın.
3. **KUR** yazarak kurulumu tamamlayın. Şema 2'den geçiyorsanız `NUM_Test_SavedLists` ve `NUM_Test_DocumentStatuses` listeleri ve dört sistem durumu oluşturulur. Kişisel listelerde okuma ve yazma yalnızca kendi öğelerine ayarlanır. Başarısız denetim varsa önce sebebini giderin. Kesintide aynı hesapla devam edin.
4. **İlişkileri denetle** çalıştırın. İki ayrı kullanıcıyla kişisel listelerin ayrılığını, eski belge durumlarını ve Excel raporunu doğrulayın. Eski istemcileri çalıştırmayın. Geri dönüş gerekiyorsa listeleri ve uygulamayı aynı yedekten geri yükleyin.

### 1.0.x sürümünden şema yükseltmesi

1. **1.0.x sürümünden geçerken** önce mevcut uygulamada bekleyen üretim ve rol eşitleme işlemlerini tamamlayın. Listeleri, izinleri, eski betiği ve uygulama klasörünü yedekleyin. Yükseltmeyi önce test kopyasında deneyin. Büyük listelerde indeks veya Lookup eklenmesi çiftlik eşiklerine takılırsa SharePoint yöneticisiyle bakım zamanı planlayın.
2. Eski sekmeleri kapatın ve entegrasyonlar dahil bütün yazmaları durdurun. Yeni dosyaları doğrudan `SiteAssets/Numarator/` içine yükleyin. Aynı ZIP'in `ScriptEditor.html` içeriğini kullanın. İstemci adresi `SiteAssets/Numarator/client/numarator.js` olmalıdır.
3. İlk kurulumu yapan hesapla `#/system` adresine girin. **KUR** eksik sütunları ve rol kayıtlarını oluşturur, bağlantıları eski verilerden doldurur ve kayıtları yeniden doğrular. Liste öğelerinin başlıkları okunabilir adlara dönüşür. Yükseltme sırasında SharePoint değişiklik tarihi ve düzenleyen kişi alanlarını güncelleyebilir. Eski kayıtlar silinmez. Büyük arşivlerde pencereyi açık tutun.
4. Bağlantı kesilirse aynı hesapla denetimi yenileyip **KUR** ile devam edin. Tutarsız UUID, yanlış hedef, bekleyen işlem veya yetki hatasında yazmaları açmayın. Bildirilen kaydı ve yedeği inceleyin. Geçiş kısmen tamamlanmış olabilir.
5. **İlişkileri denetle** ve **TEST** sonuçlarını kontrol edin. Eski bir belgenin ekini, kullanıcı rollerini ve son sıra değerini kontrol ettikten sonra yeni sürümle erişimi açın. Eski istemciler yeni sütunları güncellemez. Şema yükseltmesinden sonra yalnızca betiği geri almak güvenli bir geri dönüş sağlamaz.

## İlk kurulum ve kabul

1. Site yöneticisi hesabıyla **Yeniden denetle** seçeneğini kullanın. Denetim sonuçlarını inceleyin. İlk kurulumda eksik `NUM_Test_` listeleri, grupları ve izin düzeyi görülebilir. İşaretleri veya izinleri uyuşmayan mevcut nesneler varsa çakışmayı yöneticiyle inceleyin.
2. Kurulum için **KUR** yazıp **Kurulumu başlat** seçeneğini kullanın. Bu işlem eksik liste, alan, dizin, grup, izin düzeyi ve başlangıç kayıtlarını oluşturur. Site İçeriği’nde **Numaratör** bağlantı listesini doğrular ve 15 teknik listeyi gizler. Yeni listelerin izin devralması kesilir. Teknik listelerde kurulum hesabı ve site sahipleri tam denetimi korur. Bağlantı listesinde kurulum hesabının geçici izni kaldırılır. `NUM_Test_AddEdit` ekleme ve düzenleme izni verir, silme izni vermez.
3. **Hazır** durumunu doğrulayın. Kurulum kesildiyse aynı hesapla yeniden denetleyin. Gerekirse **Başlangıç kayıtlarını tamamla** seçeneğini kullanın. Beklenmeyen yetkileri veya dolu listelerin yapısını otomatik olarak değiştirmeye çalışmayın.
4. Kabul sınaması için **TEST** yazıp **Sınamayı başlat** seçeneğini kullanın. Bu işlem `NUM_Test_Settings` ve `NUM_Test_Attachments` listelerine kalıcı deneme kayıtları ve küçük bir metin dosyası ekler. Belge numarası üretmeden ETag çakışmasını, anahtar benzersizliğini ve yüklenen dosyanın içeriğini sınar. JSON raporunu indirip sürüm kaydına ekleyin.
5. **Uygulamaya dön** seçeneğini kullanın. **Kullanıcılar** ekranında deneme hesaplarına gerekli rolleri atayın. İzleyici ve operatör hesaplarıyla ayrı oturumlarda sayfaya erişimi, belge işlemlerini ve ek izinlerini sınayın. Deneme sitesinde iki eşzamanlı oturumla numara üretimini, ardından Excel indirmeyi kontrol edin.

## Numaratör listelerinin görevleri

**Site İçeriği → Numaratör** yöneticiler için bağlantı listesidir. Aşağıdaki 15 teknik listenin her birine `NUM_Test_` öneki eklenir. Örneğin belgeler `NUM_Test_Documents` listesinde tutulur.

| Liste | Görevi |
| --- | --- |
| Categories | Formatları kategorilere ayırır. Kategori adı, kodu, rengi ve simgesini saklar. |
| Formats | Güncel numara kalıbını, alan sırasını, sayaç kurallarını ve formatın etkinliğini tutar. |
| FormatVersions | Format değişikliklerini sürüm, tarih, işlemi yapan hesap ve o sürümün kurallarıyla saklar. |
| Sequences | Format sayaçlarını, istatistik toplamlarını ve ortak işlem kilidini tutar. Bekleyen işlem aşaması ve kaydedilen plan burada bulunur. |
| Documents | Üretilen numaraları, formatı, belge durumunu, üretim zamanını, üreten hesabı ve girilen ek bilgileri tutar. |
| Operations | Tekrarlanan istekleri tanır, önceki sonuçları bulur ve büyük aktarımların parçalarını saklar. |
| Attachments | Belgeye bağlı dosyaları, dosya bilgilerini, yükleme durumunu ve SHA-256 özetini saklar. |
| Roles | Uygulama rollerini ve her rolün izinlerini tanımlar. |
| Users | SharePoint hesaplarını rollerle eşleştirir. Etkinlik ve grup üyeliği eşitleme durumunu tutar. |
| Integrations | Entegrasyonların işlem yetkilerini, izinli formatlarını, geçerlilik süresini ve iptal bilgisini tutar. |
| AuditLogs | İşlem türünü, işlemi başlatan hesabı, zamanı ve etkilenen kayıt sayısını kaydeder. |
| Settings | Site genelindeki varsayılan domaini ve kurulum kabul sınamasının yazma, eşzamanlı değişiklik ve benzersizlik kontrolleri için deneme kayıtlarını saklar. |
| Profiles | Kullanıcıların ad, soyad ve e-posta bilgilerini saklar. |
| DocumentStatuses | Sistem ve kullanıcı tanımlı belge durumlarının adını, rengini ve sırasını tutar. |
| SavedLists | Format alanlarında yeniden kullanılabilen kişisel seçim listelerini saklar. |

### Tek belge üretiminde istekler

Yerel REST testinde oturum ve liste bilgileri hazırken, daha önce kullanılmış, kategorisiz bir formatta tek belge için 36 okuma ve 13 yazma ölçüldü. Bunların 30'u Sequences, 8'i Documents, 5'i Operations, 3'ü Formats, 2'si AuditLogs ve 1'i DocumentStatuses içindi. İlk açılış, yetki kontrolleri ve ekran yenilemeleri bu ölçüme dahil değildir. Yeni bir sayaç, bağlı kategori veya eşzamanlı işlem sayıyı değiştirebilir.

İşlem önce ortak kilidi alır, numaranın benzersizliğini kontrol eder ve planı kaydeder. Belge, sayaç ve toplamlar hazırlandığında hepsi doğrulanır, ardından tek adımda görünür olur. Uygulama güncellemeleri yeniden okuyup denetler, işlem sonucunu kaydeder ve kilidi bırakır. Toplu üretimde birden çok belge bu adımların bir bölümünü paylaşır.

## Sorun giderme

| Belirti | Kontrol |
| --- | --- |
| Site bilgisi veya HTTPS hatası | Hedef siteye ait klasik sayfayı doğrudan HTTPS ile açın. Sayfa bağlamındaki web adresini kontrol edin. |
| Uygulama yüklenemedi | Tarayıcı ağ panelinde `numarator.js` isteğinin doğru siteye gittiğini, dosya yerine oturum açma HTML'i dönmediğini, MIME türünü ve okuma izinlerini kontrol edin. Gömülü stilleri de içeren modülün bütünlük özeti betik parçasıyla eşleşmelidir. |
| Excel indirilemiyor | `assets/` altındaki Web Worker dosyasının erişimini ve sayfa ilkesinin bu dosyayı yüklemeye izin verdiğini doğrulayın. |
| İşleminiz bekliyor | Önceki işlem sürerken veya yarıda kaldığında uyarı görünür. İsteği yeniden göndermeyin. Kilit açılınca uygulama otomatik devam eder. Bekleme uzarsa yöneticinize bildirin. Beş dakikalık bekleme süresi dolduğunda kilit korunur. Yeniden denemeden önce işlem sonucunu kontrol edin. |
| Yazma yanıtı alınamadı | Yeni bir numara istemeden önce yöneticinizden **Sistem durumu → İşlem kurtarma** bölümünü incelemesini isteyin. Başka sekmede süren işlem olmadığını doğrulayın. Site sahibi veya doğrulanmış Numaratör yöneticisi **KURTAR** ile kaydedilmemiş planı iptal edebilir ya da hazırlanmış işlemi tamamlayabilir. |
| Ek yükleme kesildi | Önce ek listesini yenileyin. Kayıt görünmüyorsa aynı hesapla aynı belgeye aynı dosyayı seçin. İstemci, bekleyen kaydın adını ve SHA-256 özetini doğrulayarak tamamlamayı dener. |

## Önceki sürüme dönüş

1. Yeni yazma işlemlerini durdurun ve açık sekmeleri kapatmadan önce bekleyen işlemleri denetleyin. Etkin işlemler tamamlanana kadar sürüm değiştirmeyin.
2. Önceki uygulama sürümünün mevcut liste şeması ve verilerle uyumlu olduğunu doğrulayın. Uyumluluk bilinmiyorsa erişimi sınırlı tutup bir yedek üzerinde sınayın.
3. Klasik sayfanın önceki sürümünü geri yükleyin veya önceki ZIP'in `ScriptEditor.html` içeriğini web bölümüne yeniden yapıştırın. Önceki paketin dosyalarını o paketin betiğinde belirtilen konuma geri yükleyin. Sayfayı yayımlayıp yeni bir oturumda **Sistem durumu** denetimini tekrarlayın.
4. İlk kurulumdan vazgeçiyorsanız uygulamayı içermeyen sayfa sürümünü geri yükleyin veya yeni sayfaya erişimi kapatın. Listeleri, ekleri, grupları ve izinleri envantere kaydedin. Bu adımlar veri ve sayaçları geri almaz. Veri kurtarma gerekirse belge kayıtlarını, ekleri ve sıra sayaçlarını birlikte değerlendirerek yetkili yedekleme sorumlusuyla ilerleyin.
