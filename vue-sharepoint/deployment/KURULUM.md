# Numaratör 2.9.0 · SharePoint Server 2019

Bu paket klasik bir SharePoint sayfasındaki **Betik Düzenleyicisi** (Script Editor) web bölümünde çalışır. Uygulama, açık SharePoint oturumunu ve sayfanın ait olduğu web sitesini kullanır. Liste kurulumu ve kabul sınaması ayrı onay ister.

**Canlıya sıfırdan kurulum.** Bu paket `NUM_` önekini kullanır. Örneğin favoriler `NUM_Favorites`, belgeler `NUM_Documents` ve sayaçlar `NUM_Sequences` listesinde tutulur. Test kurulumunun kayıtları, sayaçları, kullanıcı atamaları ve entegrasyonları taşınmaz. Eski listeler silinmez veya yeniden adlandırılmaz.

## Dağıtımdan önce

- Sıfırdan kurulumda hedef sitede önceki kurulumdan kalan **Numaratör** bağlantı listesi bulunmamalı. Başka bir kuruluma ait aynı adlı liste varsa işlem yazma yapmadan durur. Bu durumda temiz bir hedef site seçin. Mevcut canlı kurulum için [güncelleme adımlarını](#mevcut-kurulumu-güncelleme) izleyin.
- Uygulama, `manifest.json` ve entegrasyon istemcisini aynı ZIP'ten alın. Eski test istemcileri eski listeleri hedefler.

- Hedef sitede HTTPS, klasik sayfa, Betik Düzenleyicisi ve `SiteAssets` kitaplığının kullanılabildiğini doğrulayın. Güncel bir Edge veya Chrome sürümüyle çalışın. Sayfanın JavaScript modüllerini, CSS dosyalarını ve aynı kaynaktaki Web Worker dosyalarını yükleyebildiğini kontrol edin.
- Sayfa ve uygulama dosyaları için kullanıcılara okuma izni verin. Sayfaya ve `manifest.json` dahil tüm uygulama dosyalarına yazma erişimini dağıtım sorumlularıyla sınırlayın. Tarayıcı beklenen SHA-384 özetini manifestten alır. Hem manifesti hem de modülü değiştirebilen biri kullanıcı oturumunda kod çalıştırabilir.
- Önce bir deneme sitesinde kurun. Mevcut bir dağıtımı değiştiriyorsanız sayfanın önceki sürümünü, çalışan betik parçasını ve mevcut uygulama dosyalarının yedeğini saklayın. Liste verileri, dosya ekleri ve izinler için geri yüklenebilir yedek bulunduğunu doğrulayın.
- Kurulumu yapacak hesap sayfayı düzenleyebilmeli, dosyaları yükleyebilmeli, liste oluşturabilmeli ve izinleri yönetebilmelidir. Kurum ilkesi betik çalıştırmayı engelliyorsa site yöneticisinden onaylı dağıtım yolunu öğrenin.

## Paketi doğrulama

Derleme makinesinde `vue-sharepoint` klasöründe `npm ci` ve `npm run build` komutlarıyla ZIP ve özet dosyası oluşturulur. Hazır ZIP ile dağıtım yapan kişinin Node.js kurması gerekmez.

PowerShell'de ZIP ile birlikte verilen `.sha256` dosyasını güvenilir dağıtım kaydındaki özetle karşılaştırın. Aşağıdaki komutları iki dosyanın bulunduğu klasörde çalıştırın.

```powershell
$zip = 'Numarator_SP2019_v2.9.0.zip'
$expected = ((Get-Content -Raw -LiteralPath "$zip.sha256") -split '\s+')[0]
if ((Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash -ne $expected) {
  throw 'Paket özeti uyuşmuyor.'
}
Expand-Archive -LiteralPath $zip -DestinationPath '.\Numarator-2.9.0'
```

ZIP içindeki `SHA256SUMS.txt` her dosyanın SHA-256 özetini içerir. Dosya adlarının ve içeriklerin korunduğunu açılan klasörde doğrulayabilirsiniz. Özet dosyası kendisini kapsamaz.

## Klasik sayfaya ekleme

1. Arşivdeki `SiteAssets/Numarator/` klasörünü alt klasörleriyle birlikte hedef sitenin `SiteAssets` kitaplığına yükleyin. Örneğin hedef sitenin yolu `/sites/arsiv` ise uygulama dosyası `/sites/arsiv/SiteAssets/Numarator/numarator.js` olmalıdır. Sürüm klasörü eklemeyin.
2. Kitaplıkta teslim veya onay süreci varsa tamamlayın. Okuma yetkili bir hesapla `manifest.json`, `numarator.js` ve Excel raporları için `assets/` altındaki Worker dosyasına erişimi doğrulayın. `client/numarator.js` diğer uygulamalara yönelik ayrı istemcidir.
3. Aynı sitede Numaratör için bir klasik sayfa açın veya oluşturun. Sayfayı düzenleyin, **Betik Düzenleyicisi** web bölümünü bir kez ekleyin ve **Kod parçasını düzenle** seçeneğini açın.
4. ZIP kökündeki `Script-Editor.txt` dosyasını UTF-8 metin olarak açın. İçeriğinin tamamını yapıştırıp kaydedin. `ScriptEditor.html` aynı kodu içerir. Sayfaya yalnızca birini ekleyin. Sayfanın teslim veya yayımlama işlemlerini tamamlayın. Kullanıcıları bu sayfaya yönlendirin. `index.html` dosyasını doğrudan açmak SharePoint sayfa bağlamını sağlamaz.
5. Sayfayı yenileyin. Yükleyici adresi `window._spPageContextInfo.webAbsoluteUrl` değerinden alır ve sayfayla aynı protokol, sunucu adı ve bağlantı noktasını gerektirir. Hedef adres HTTPS olmalıdır. Sayfanın URL'sine `#/system` ekleyerek **Sistem durumu** ekranını açın.

## Mevcut kurulumu güncelleme

**2.2.0 ve önceki sürümlerden geçerken** mevcut Betik Düzenleyicisi kodunu yeni ZIP'teki `Script-Editor.txt` içeriğiyle bir kez değiştirip sayfayı yayımlayın. İkinci bir web bölümü eklemeyin. Bu işlemi yeni dosyaları yükledikten sonra yapın.

**2.2.1 yükleyicisiyle HTML yanıtı alıyorsanız** mevcut Betik Düzenleyicisi kodunu yeni `Script-Editor.txt` ile bir kez değiştirip sayfayı yayımlayın. Bu düzeltme mevcut 2.2.1 uygulama dosyalarıyla da çalışır. Doğrudan bağlantı HTML döndürürse yükleyici aynı dosyanın içeriğini SharePoint REST üzerinden bir kez ister.

**Sonraki güncellemelerde** aynı yükleyiciyi koruyun. Dosya adları veya bütünlük özetleri değiştiğinde sayfayı yeniden düzenlemeniz gerekmez.

1. ZIP'i doğrulayın. Çalışan sürümü yedekleyin, bekleyen işlemlerin bitmesini bekleyin ve güncelleme sırasında erişimi sınırlayın.
2. ZIP'teki `SiteAssets/Numarator/` içeriğini alt klasörleriyle aynı konuma yükleyin. Önce alt klasörleri ve uygulama dosyalarını, **en son `manifest.json` dosyasını** yayımlayın. Modül ve manifest farklı paketlerden geldiği sürece yeni açılışlarda bütünlük denetimi başarısız olabilir.
3. İlk geçişte yukarıdaki kod değişikliğini yapın. Sayfayı yenileyip uygulama sürümünü ve **Sistem durumu** ekranını kontrol edin. Açık sekmeler yenilendiğinde yeni sürümü alır.

## Görünüm ve yönetici erişimi

Numaratör varsayılan olarak tam ekran açılır. Numaratör yöneticileri **Ayarlar → Yönetici ayarları → Pencere** seçeneğiyle uygulamayı web bölümünde kullanabilir. SharePoint üst çubuğu ve yan menü yeniden kullanılabilir. Web bölümünün yüksekliğini otomatik bırakın. Aynı ayardan **Tam ekran** seçeneğine dönebilirsiniz.

Tercih yalnızca seçimi yapan yöneticinin hesabı ve ilgili site için bu tarayıcıda saklanır. Tarayıcı depolamaya izin vermiyorsa seçim sayfa yenilenene kadar geçerlidir.

Esc yalnızca iç menü ve pencereleri kapatır. Tarayıcının adres çubuğu ve yetki denetimleri korunur. Sayfayı güncellemek için site yöneticisi sayfa kitaplığından düzenleme moduna girer. Betik, klasik düzenleme alanları etkin olduğunda uygulamayı başlatmaz. İlk dağıtımdan önce ayrı bir deneme sayfasında düzenleme ve sürüm geri yükleme yolunu doğrulayın.

### 2.9.0 sürümüne yükseltme

Listeleri yedekleyin. Önceki sürümde bekleyen işlemleri tamamlayın ve açık sekmeleri kapatın.
Yeni paketi yükledikten sonra site sahibiyle **Sistem ve kurtarma** ekranında liste yükseltmesini
çalıştırıp ilişkileri doğrulayın. Şema 13 geçmiş aktarımları günlük toplamlara ekler.
Belge tarihleri, revizyonlar ve sıra sayaçları korunur. Yükseltme sırasında
bağlantı kesilirse **KUR** işlemini yeniden başlatın.
Tarayıcı entegrasyonlarını da yeni paketteki istemciyle güncelleyin.
Yeni revizyonlar oluşturulduktan sonra eski istemciyle listeye yazmayın.

### Varsayılan domain

**Ayarlar → Yönetici ayarları → Varsayılan domain** alanına Windows etki alanını yazıp **Domaini kaydet** seçeneğini kullanın. Değer site genelinde geçerlidir. Boş kaydetmek otomatik eklemeyi kapatır. Kurulum veya şema değişikliği gerekmez.

Örneğin varsayılan domain FIRMA ise site sahibi kullanıcı eklerken yalnızca ayse yazabilir. SharePoint hesabı `FIRMA\ayse` olarak çözer. Açıkça girilen farklı bir etki alanı, kullanıcı@firma.example veya tam SharePoint hesabı korunur. Hesap atamaları SharePoint kimliği ve tam oturum adıyla doğrulanır. Aynı kısa adı kullanan hesaplar kullanıcı listesinde SharePoint ID ile ayırt edilir.

Yeni belge numaralarında **Kullanıcı kodu** alanı da kısa adı kullanır. Daha önce üretilmiş numaralar değişmez. Bu alanı kullanan formatların önizlemesini ve varsa dış sistemlerin numara desenlerini yükseltmeden önce kontrol edin.

## Canlı kurulumun erişim sınırları

Kurulum, `NUM_Readers`, `NUM_Operators`, `NUM_Designers`, `NUM_Uploaders`, `NUM_Downloaders` ve `NUM_Admins` gruplarını kullanır. Canlı hesapların rollerini kurulumdan sonra **Kullanıcılar** ekranında atayın. Entegrasyonları yeni sitede yeniden tanımlayın.

`NUM_Profiles` listesine erişimi olan kullanıcılar profillerdeki ad, soyad ve e-posta bilgilerini okuyabilir. Normal kullanıcılar yalnızca kendi profilini düzenleyebilir. `NUM_SavedLists`, `NUM_SegmentFavorites` ve `NUM_Favorites` listelerinde normal kullanıcıların erişimi kendi öğeleriyle sınırlıdır.

**Geri bildirim gizliliği.** `NUM_Feedback` ve `NUM_FeedbackReads` için normal kullanıcılar `NUM_Submit` ile kayıt ekleyebilir ve yalnızca kendi kayıtlarını okuyabilir. Yönetim site sahipleriyle sınırlıdır. Bu listelere ek izin veya sürüm geçmişi tanımlamayın. Kurulumdan sonra iki ayrı kullanıcı ve site sahibiyle erişimi sınayın.

**Site İçeriği → Numaratör** altında 21 Türkçe bağlantı yer alır. Bağlantı listesinde site sahiplerinin tam denetim, `NUM_Admins` grubunun okuma izni vardır. Yetkili bir site sahibi veya site koleksiyonu yöneticisiyle kurulum yapın. Kurulum yarıda kalırsa aynı hesapla **Yeniden denetle** seçeneğini kullanın. Yalnızca eksikler varsa **KUR** ile devam edin.

## İlk kurulum ve kabul

1. Site yöneticisi hesabıyla **Yeniden denetle** seçeneğini kullanın. Denetim sonuçlarını inceleyin. İlk kurulumda eksik `NUM_` listeleri, grupları ve izin düzeyi görülebilir. İşaretleri veya izinleri uyuşmayan mevcut nesneler varsa çakışmayı yöneticiyle inceleyin.
2. Kurulum için **KUR** yazıp **Kurulumu başlat** seçeneğini kullanın. Bu işlem eksik liste, alan, dizin, grup, izin düzeyi ve başlangıç kayıtlarını oluşturur. Site İçeriği’nde **Numaratör** bağlantı listesini doğrular ve 21 teknik listeyi gizler. Yeni listelerin izin devralması kesilir. Teknik listelerde kurulum hesabı ve site sahipleri tam denetimi korur. Bağlantı listesinde kurulum hesabının geçici izni kaldırılır. `NUM_AddEdit` ekleme ve düzenleme izni verir, silme izni vermez.
3. **Hazır** durumunu doğrulayın. Kurulum kesildiyse aynı hesapla yeniden denetleyin. Gerekirse **Başlangıç kayıtlarını tamamla** seçeneğini kullanın. Beklenmeyen yetkileri veya dolu listelerin yapısını otomatik olarak değiştirmeye çalışmayın.
4. Kabul sınaması için **TEST** yazıp **Sınamayı başlat** seçeneğini kullanın. Bu işlem `NUM_Settings` ve `NUM_Attachments` listelerine kalıcı deneme kayıtları ve küçük bir metin dosyası ekler. Belge numarası üretmeden ETag çakışmasını, anahtar benzersizliğini ve yüklenen dosyanın içeriğini sınar. JSON raporunu indirip sürüm kaydına ekleyin.
5. **Uygulamaya dön** seçeneğini kullanın. **Kullanıcılar** ekranında deneme hesaplarına gerekli rolleri atayın. İzleyici ve operatör hesaplarıyla ayrı oturumlarda sayfaya erişimi, belge işlemlerini ve ek izinlerini sınayın. Deneme sitesinde iki eşzamanlı oturumla numara üretimini, ardından Excel indirmeyi kontrol edin.

## Numaratör listelerinin görevleri

**Site İçeriği → Numaratör** yöneticiler için bağlantı listesidir. Aşağıdaki 21 teknik listenin her birine `NUM_` öneki eklenir. Örneğin belgeler `NUM_Documents` listesinde tutulur.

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
| Feedback | Gönderene özel mesajları ve site sahibi yanıtlarını tutar. |
| FeedbackReads | Gösterilen yanıtların kimliklerini kullanıcı bazında saklar. |
| SegmentFavorites | Format tasarımcısının yıldızladığı segmentleri ekleme sırasıyla saklar. |
| Favorites | Her kullanıcının yıldızladığı formatların kimliklerini sıralı olarak saklar. |
| Announcements | Adminlerin duyuru metinlerini, yayın tarihlerini, hedef kitleyi ve gösterim sıklığını saklar. |
| AnnouncementReads | Duyuru onaylarını hesap bazında saklar. Normal kullanıcı yalnızca kendi kaydını okur ve düzenler. |

Şema 8 için site sahibi **Sistem ve kurtarma** ekranında kurulumu denetlemeli ve eksik listeleri oluşturmalıdır. Hedefleme uygulamanın giriş penceresi için geçerlidir. `NUM_Announcements` listesine doğrudan okuma izni olanlar tüm duyuruları görebileceği için özel veya gizli içerik yayımlamayın.

### Geçmiş belgeler

Yönetici olarak **Belgeler → Belge ekle** ekranında bir format seçin. Her satıra bir belge numarası girin veya Excel'den numaraları başlıksız tek sütun halinde yapıştırın. Bir defada en fazla 100 belge ekleyebilirsiniz. Baştaki sıfırları korumak için Excel'de numara sütununu metin olarak biçimlendirin.

**Önizle** ile aynı gruptaki tekrarları ve iptal edilmiş belgeler dahil kayıtlı numaraları kontrol edin. Hatalı satırları düzeltip tekrar önizleyin. Kaydederken numaralar yeniden denetlenir ve grup birlikte kaydedilir. Yanlış bir kaydı iptal edin. Geçmiş belge için doğru numarayı elle ekleyin, yanlış üretilen bir belge için yeni numara üretin. İptal edilen numara ayrılmış kalır.

Aktarım sayacı değiştirmez. Sayaç 120 iken 150 eklenirse üretim 121'den devam eder ve 150'ye gelince kayıtlı numarayı atlar. Belgeler ve Excel'de kaynak, aktaran kişi ve aktarım tarihi yer alır. Yeni kayıtlarda eklenme tarihi kullanılır. Önceden girilmiş belge tarihleri korunur.

Dashboard takvimi ve günlük, haftalık, aylık belge sayıları geçmiş aktarımları da içerir. Takvimde bir gün seçtiğinizde **Belgeler** o günün kayıtlarını gösterir. Tarihleri değiştirebilir, filtreleri temizleyebilir veya yetkiniz varsa sonucu Excel'e aktarabilirsiniz. Geçmiş aktarımlar Son üretimler ve Kullanım Analizi'ne dahil edilmez.

Şema 13 için site sahibiyle **KUR** işlemini tamamlayın. Geçmiş belge kaydından önce tüm uygulama ve entegrasyon istemcilerini güncelleyin. Eski sürümler boş sıra ve üretici alanlarını veya aynı numaranın birden fazla revizyonunu desteklemeyebilir.

### Tek belge üretiminde istekler

Yerel REST testinde oturum ve liste bilgileri hazırken, daha önce kullanılmış, kategorisiz bir formatta tek belge için 36 okuma ve 13 yazma ölçüldü. Bunların 30'u Sequences, 8'i Documents, 5'i Operations, 3'ü Formats, 2'si AuditLogs ve 1'i DocumentStatuses içindi. İlk açılış, yetki kontrolleri ve ekran yenilemeleri bu ölçüme dahil değildir. Yeni bir sayaç, bağlı kategori veya eşzamanlı işlem sayıyı değiştirebilir.

İşlem önce ortak kilidi alır, numaranın benzersizliğini kontrol eder ve planı kaydeder. Belge, sayaç ve toplamlar hazırlandığında hepsi doğrulanır, ardından tek adımda görünür olur. Uygulama güncellemeleri yeniden okuyup denetler, işlem sonucunu kaydeder ve kilidi bırakır. Toplu üretimde birden çok belge bu adımların bir bölümünü paylaşır.

## Sorun giderme

| Belirti | Kontrol |
| --- | --- |
| Site bilgisi veya HTTPS hatası | Hedef siteye ait klasik sayfayı doğrudan HTTPS ile açın. Sayfa bağlamındaki web adresini kontrol edin. |
| manifest.json yerine HTML geldi | Ağ panelinde `GetFileByServerRelativeUrl(…)/$value` yanıtını kontrol edin. İki istek de HTML döndürüyorsa oturumu, dosyanın yayımlandığını ve okuma izinlerini doğrulayın. Dosyanın kendisi geçerli JSON içermelidir. |
| Uygulama dosyaları yüklenemedi | Ağ panelinde `numarator.js?v=…` isteğinin doğru siteye gittiğini kontrol edin. MIME türlerini ve okuma izinlerini doğrulayın. Modülün SHA-384 özeti manifestteki `main.integrity` ile eşleşmelidir. |
| Excel indirilemiyor | `assets/` altındaki Web Worker dosyasının erişimini ve sayfa ilkesinin bu dosyayı yüklemeye izin verdiğini doğrulayın. |
| İşleminiz bekliyor | Önceki işlem sürerken veya yarıda kaldığında uyarı görünür. İsteği yeniden göndermeyin. Kilit açılınca uygulama otomatik devam eder. Bekleme uzarsa yöneticinize bildirin. Beş dakikalık bekleme süresi dolduğunda kilit korunur. Yeniden denemeden önce işlem sonucunu kontrol edin. |
| Yazma yanıtı alınamadı | Yeni bir numara istemeden önce yöneticinizden **Sistem durumu → İşlem kurtarma** bölümünü incelemesini isteyin. Başka sekmede süren işlem olmadığını doğrulayın. Site sahibi veya doğrulanmış Numaratör yöneticisi **KURTAR** ile kaydedilmemiş planı iptal edebilir ya da hazırlanmış işlemi tamamlayabilir. |
| Ek yükleme kesildi | Önce ek listesini yenileyin. Kayıt görünmüyorsa aynı hesapla aynı belgeye aynı dosyayı seçin. İstemci, bekleyen kaydın adını ve SHA-256 özetini doğrulayarak tamamlamayı dener. |

## Önceki sürüme dönüş

Test sürümünün dosyaları canlı listelere bağlanmaz. Aşağıdaki adımlar yalnızca aynı liste adlarını ve uyumlu şemayı kullanan canlı sürümler içindir.

1. Yeni yazma işlemlerini durdurun ve açık sekmeleri kapatmadan önce bekleyen işlemleri denetleyin. Etkin işlemler tamamlanana kadar sürüm değiştirmeyin.
2. Önceki uygulama sürümünün mevcut liste şeması ve verilerle uyumlu olduğunu doğrulayın. Uyumluluk bilinmiyorsa erişimi sınırlı tutup bir yedek üzerinde sınayın.
3. Önceki paketin `SiteAssets/Numarator/` içeriğini geri yükleyin. Paket manifest kullanıyorsa `manifest.json` dosyasını en son yayımlayın ve sayfa kodunu koruyun. Manifestsiz bir sürüme dönüyorsanız o sürümün sayfasını geri yükleyin veya o ZIP'in `Script-Editor.txt` içeriğini web bölümüne yapıştırıp sayfayı yayımlayın. Yeni bir oturumda **Sistem durumu** denetimini tekrarlayın.
4. İlk kurulumdan vazgeçiyorsanız uygulamayı içermeyen sayfa sürümünü geri yükleyin veya yeni sayfaya erişimi kapatın. Listeleri, ekleri, grupları ve izinleri envantere kaydedin. Bu adımlar veri ve sayaçları geri almaz. Veri kurtarma gerekirse belge kayıtlarını, ekleri ve sıra sayaçlarını birlikte değerlendirerek yetkili yedekleme sorumlusuyla ilerleyin.
