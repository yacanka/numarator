# Numaratör · Vue ve SharePoint Server 2019

Ayrı bir Vue 3 uygulamasıdır. Tarayıcı, klasik sayfanın açık Windows/SharePoint oturumuyla aynı HTTPS sitesinin REST uçlarına bağlanır. Veriler yalnızca bu sürümün `NUM_` listelerinde tutulur. Django veritabanından otomatik aktarım yapılmaz. İlk kurulumda üretim formatı, kategori veya belge oluşturulmaz.

**Kurulum ve geri dönüş** için kaynak ağaçta [dağıtım rehberini](deployment/KURULUM.md), hazır pakette kökteki `KURULUM.md` dosyasını izleyin. Kurulumu site izinlerini yönetebilen bir hesapla ayrı bir test sitesinde yapın. Microsoft'un [SharePoint Server 2019 yaşam döngüsüne](https://learn.microsoft.com/en-us/lifecycle/products/sharepoint-server-2019) göre genişletilmiş destek Temmuz 2026'da sona erdi. Üretime geçmeden önce kurumun destek ve güvenlik kararını alın.

## Geliştirme

Node.js 22.18+ veya güncel 24/26 ve npm ile bu klasörde çalışın. Node.js yalnızca geliştirme, sınama ve derlemede kullanılır.

```sh
npm ci
npm run dev
npm test
npm run test:browser
npm run build
npm run test:release
npm audit
```

Yerel Vite oturumu yalnızca localhost veya 127.0.0.1 üzerinde ve SharePoint bağlamı yoksa bellekte üç örnek belge oluşturur. Yenileme verileri sıfırlar. Tarayıcı sınamaları Windows'ta kurulu Chrome veya Edge'i bulur. Diğer ortamlarda `CHROME_PATH` tanımlanabilir veya `npx playwright install chromium` çalıştırılabilir.

`npm run build` tip denetimi, uygulama, istemci ve bildirim dosyalarını derler. `package/Numarator_SP2019_v2.8.0.zip` ve yanında SHA-256 dosyası oluşur. Üretim paketi yerel veri kaynağına geçmez. Derlemeyi statik dosyadan açmak SharePoint oturumu sağlamaz.

## Tam ekran ve pencere modu

Klasik sayfaya ilk kurulumda veya eski yükleyiciden geçerken `Script-Editor.txt` içeriğini bir kez yapıştırın. `ScriptEditor.html` aynı kodu içerir. Sonraki güncellemelerde yalnızca `SiteAssets/Numarator/` içeriğini yenileyin. Yükleme sırası için `KURULUM.md` içindeki **Mevcut kurulumu güncelleme** bölümünü izleyin.

Yükleyici HTTPS site adresini doğrular ve her sayfa açılışında `manifest.json` dosyasını önbelleği kullanmadan okur. Modülün sürümlü adresini ve SHA-384 bütünlük özetini bu dosyadan alır. Paketleme sırasında Vue stilleri modüle gömülür. Excel çalışanı yalnızca rapor istendiğinde yüklenir. `client/numarator.js` ayrı entegrasyon istemcisidir.

Uygulama varsayılan olarak `dialog.showModal()` ile tam ekranda açılır. Yöneticiler **Ayarlar → Yönetici ayarları** bölümünde **Pencere** seçeneğiyle SharePoint menülerine erişebilir. Bu modda `dialog.show()` aynı uygulamayı web bölümünde tutar. Seçim tarayıcıda site ve yönetici hesabına göre saklanır. Shadow DOM, sayfanın stilleriyle uygulamanın stillerini ayırır. Vue pencere ve menüleri aynı katmana taşır. Naive UI olaylarını bu katmanda dinlemek için `evtd` uyarlaması kullanılır. Esc iç pencereleri kapatabilir, ana ekranı kapatmaz. Bu görünüm erişim yetkilerini değiştirmez.

## İşlev ve uyumluluk

Yalnızca yöneticiler sol menüdeki **Yönetici** grubunu görür. Bu gruptan **Sistem ve kurtarma**, **Kullanım Analizi**, **Entegrasyonlar**, **Duyurular** ve **Kullanıcılar** ekranlarına ulaşabilirsiniz. Profil ve tema ayarları herkes için **Ayarlar** ekranındadır.

| Alan | Vue + SharePoint davranışı |
| --- | --- |
| Panel | Toplam, aktif, kullanılan ve iptal edilen sayılar, bugün, pazartesiyle başlayan hafta, ay, son 12 ayın etkinliği ve ilk 10 format |
| Formatlar | Arama, filtre, ekleme, düzenleme, kopyalama, etkinleştirme, devre dışı bırakma, arşiv, sürüm geçmişi, kategori yönetimi ve önizleme |
| Üretim | Adım adım tek numara üretimi ve canlı önizleme. Yönetim → Formatlar üzerinden tek seferde 1–100 numara |
| Belgeler | Detay, ortak not, arama, durum, tarih, kategori, format ve seçim listesi filtreleri, kopyalama, CSV, Excel ve 100 belgeye kadar toplu durum değişikliği |
| Ekler | Belge başına birden çok ek, aynı isimle ayrı dosyalar, özgün adla indirme, dosya başına 25 MiB, PDF, DOCX, XLSX, PPTX, PNG ve JPEG. Site sınırı daha düşük olabilir |
| Kullanıcılar | Windows hesabına rol atama, rol düzenleme, devretme, pasifleştirme, profil ve görünüm tercihleri. Parola ve davet işlemlerini kurum yönetir. Uygulamadan çıkış Windows oturumunu kapatmaz |
| Entegrasyon | Aynı sitede kullanıcının yetkileriyle çalışan ES modülü, TypeScript kaynağı ve bildirimleri. Django anahtarları, sunucusuz çalışan bu sürüme taşınmaz |

Tarih hesapları İstanbul saatini ve REST yanıtındaki sunucu saatini kullanır. Haftalar ISO takvimine göre hesaplanır. Sayaçlar kayıpsız ondalık metinle saklanır. Dönem değişikliklerinde ilgili dönemin en yüksek değerinden devam edilir. Belge numarası 200 karakterle sınırlıdır. Kullanıcı kodu yeni numaralarda ve önizlemelerde kısa kullanıcı adıdır. Önceden üretilen belge numaraları değişmez. Tarayıcı, doğrulama desenlerinde bazı karmaşık tekrarları, ileri/geri bakışları ve geri başvuruları reddeder. Mevcut özel desenleri yeniden kullanmadan önce sınayın.

**Kullanıcılar → Kullanıcı ekle** ekranında site sahibi, **Kurumsal hesap** alanına
ad soyad veya kullanıcı adının en az üç karakterini yazarak SharePoint kişi
önerilerini görebilir. Arama kapsamını sitenin People Picker ayarları belirler.
Bir öneri seçtiğinizde tam Windows hesap adı aynı alana yazılır. Öneri seçmeden
de kullanıcı adını elle girebilir veya seçtiğiniz hesabı değiştirebilirsiniz.
**Kaydet ve eşitle** alanın son değerini doğrular ve seçilen rolü atar.

Site sahibi **Kaldır** ile bireysel atamayı ve Numaratör grup üyeliklerini kaldırabilir.
Windows hesabı, site sahibi yetkileri ve belge geçmişi korunur. Everyone etkinse kişi
İzleyici olarak girebilir. Uygulama girişini engellemek için **Pasif** seçin.

### Everyone ile toplu İzleyici erişimi

Site sahibi aynı alana **Everyone**, **Herkes** veya `c:0(.s|true` yazabilir.
İzleyici rolü sabittir. Kapsamı onaylayıp **Kaydet ve eşitle** seçeneğine
basınca SharePoint'te kimliği doğrulanmış ve uygulama sayfasına erişebilen
kullanıcılar tek tek eklenmeden giriş yapabilir. Sayfanın ve SiteAssets
dosyalarının izinleri değişmez. Everyone başlangıçta kapalıdır.

- Bireysel atamalar önceliklidir. Pasif, bekleyen veya tutarsız bireysel
  atamalar Everyone üzerinden uygulamaya giriş sağlamaz. Site sahipleri
  mevcut yetkilerini korur. Her kullanıcı kendi SharePoint kimliğiyle çalışır.
- Everyone etkinleştirildiğinde `NUM_Readers` grubuna eklenir. **Pasif hesaplar
  dahil herkes bu gruba açık listelere doğrudan erişebilir.** Buna belge,
  kullanıcı ve profil bilgileri dahildir. Bu kapsam uygun değilse Everyone'ı
  etkinleştirmeyin.
- Uygulama `NUM_Settings` içindeki grup atamasını ve `NUM_Readers` üyeliğini
  doğrular. İzleyici (`viewer`) rolünde standart görüntüleme izinleri dışında
  izin varsa Everyone kullanılamaz. AD güvenlik grupları henüz desteklenmez.
- Kapatmak için **Kullanıcılar → Everyone → Düzenle** altında **Pasif** seçin
  ve onaylayın. Kesinti olursa **Eşitle** ile tekrar deneyin. İşlem doğrulanana
  kadar uygulama grup üzerinden erişim vermez. SharePoint liste izinleri için
  `NUM_Readers` üyeliğini ayrıca kontrol edin.

### Üretim ve belgeler

**Üretim** menüsünde aktif bir format seçin. Liste seçenekleri ve düzenlenebilir
alanlar sırayla açılır. Önceki adımın başlığına tıklayarak girişinizi değiştirebilirsiniz.
Önizlemede sayaç ve kontrol basamağı için `#`, rastgele karakterler için `X` görünür.
**Numara Üret** bir belge oluşturur. **Aynı formatla tekrar** son girişlerinizi
korur ve yeni bir numara için yeniden onayınızı bekler. Toplu üretim için
**Yönetim → Formatlar → Oluştur** seçeneğini kullanın. **Toplu numara üret**
izni 2–100 adet için gereklidir. Bu izin başlangıçta format yöneticisine
ve yöneticilere verilir. Operatör **Üretim** ekranından tek numara üretir
ve **Yönetim** menüsünü görmez.

**Yönetim → Formatlar → Sırayı düzenle** ile format düzenleme yetkisi olanlar
ortak sıralamayı değiştirebilir. Kartı tutamacından sürükleyin, tutamaçta yön
tuşlarını kullanın veya **Taşı** ile önüne yerleştireceğiniz formatı arayın.
**Geri al** son hareketi geri alır. **Kaydet** tüm sırayı yayımlar.
Yeni formatlar sona eklenir. Üretimde önce kişisel favoriler, ardından
diğer aktif formatlar yönetimdeki sırayla görünür.

**Üretim** ekranında kartın sağ üstündeki yıldız formatı ilk sıraya taşır.
Yıldıza tekrar basınca format normal sırasına döner. Favoriler hesabınıza
bağlıdır ve arama ile kategori filtrelerine uyar.

**Dashboard → Son Ürettiklerim** arayüzde ürettiğiniz son beş numarayı gösterir.
**Tüm Son Üretilenler** tüm kullanıcıların ve entegrasyonların son beş numarasını
gösterir. Her numara ayrı satırdadır. Sağdaki düğmeyle numarayı kopyalayabilirsiniz.

**Belgeler** ekranında bir format seçince her seçim listesi için bir filtre açılır.
Filtrelenmiş Excel raporu ve belge listesi seçtiğiniz tüm koşullara uyan belgeleri gösterir.
Belge detayındaki **Notlar** alanını belgeyi görebilen herkes okuyabilir.
Durum değiştirme yetkisine sahip kişiler ortak notu düzenleyebilir (en fazla 2.000 karakter).
Notlar Excel raporuna ve harici entegrasyon yanıtlarına eklenmez.

**Yönetim → Formatlar** ekranında kartlar kategoriyi gösterir. Bir formatı kaydettiğinizde bu ekrana dönersiniz.
Köşeli parantezli yer tutucularda segment anahtarı görünür. Örneğin `dept` anahtarını ve
`Birim` etiketini kullanırsanız önizlemede `[DEPT]`, üretim adımının başlığında **Birim** görünür.

**Belge adı** isteğe bağlıdır. Belgeyi görüntüleme ve durum değiştirme izinleriyle üretim sonucunda
veya belge detayında en fazla 200 karakterlik bir ad kaydedebilir ya da mevcut adı temizleyebilirsiniz.
**Belgeler** ekranında numara veya adla arama yapabilirsiniz. Excel raporu adı ve revizyon numarasını içerir.

**Belgeler → Belge detayı → Revizyon atlat** aynı numara için yeni bir kayıt oluşturur.
Belge görüntüleme ve numara üretme izinleri gerekir. Geçmişten aktarılan belgeler dahil,
yalnızca son revizyon üzerinden ilerleyebilirsiniz. İptal edilmiş belgelerde işlem kapalıdır.
Ad, durum ve numara bilgileri devralınır. Notlar ve ekler önceki kayıtta kalır.
İkinci revizyondan itibaren her satırda numaranın yanında revizyon görünür.
**Revizyon geçmişi** üzerinden önceki kayıtları açabilirsiniz. Kopyalama yalnızca numarayı alır.
Yeni revizyon sıra sayacını ilerletmez. Belge toplamına ve işlemi yapan kişinin o günkü üretimine eklenir.

**Belgeler → Oluşturan** alanında **Ben** seçeneği, hesabınıza bağlı
entegrasyonların ürettiklerini de getirir. Bir kullanıcı arayabilir veya
**Tüm kullanıcılar** seçeneğine dönebilirsiniz. Filtre seçimleri aynı hesap
ve tarayıcıda korunur. Numara ve belge adı araması sekme kapatılınca silinir.
**Filtreleri temizle** kayıtlı filtreleri sıfırlar. Format bağlantıları
kayıtlı filtrelerinizi değiştirmez.

Kişisel favoriler canlı sitede `NUM_Favorites` listesinde tutulur.

### Duyurular ve Kullanım Analizi

Admin **Duyurular** ekranında başlık, metin, tür, hedef kitle, gösterim sıklığı ve isteğe bağlı yayın tarihlerini belirler. Tarihler Türkiye saatine göredir. Başlangıcı boş olan aktif duyuru hemen yayımlanır. Bitiş boşsa admin pasife alana kadar yayında kalır. Hedef olarak tüm hesaplar, birden fazla rol veya belirli kullanıcılar seçilebilir.

Girişte duyurular tek pencerede sırayla görünür. Son sayfadaki **Tümünü Okudum** düğmesi gösterilen duyuruları hesabınızda onaylar. Onay vermeden kapatırsanız uygun duyurular bir sonraki girişte tekrar gösterilir. Onaydan sonra **Bir kez**, **Günde bir kez** veya **Her girişte** kuralı uygulanır. Düzenlenen duyurunun yeni sürümü tekrar gösterilir. Bakım ve devre dışı sayfası duyurulardan bağımsızdır.

**Kullanım Analizi** yalnızca adminlere açıktır. Dönem, format, kategori, kullanıcı ve kaynak filtrelerini seçip **Uygula** düğmesine basın. İlk açılışta son 30 gün önceki 30 günle karşılaştırılır. Karşılaştırma için özel tarihler de girebilirsiniz. Seçilen dönemde oluşturulan her revizyon, iptal edilenler dahil, bir kez sayılır. Durum oranları güncel duruma göredir. Kullanıcı tablosu sadece arayüz üretimlerini içerir. Kullanıcı seçilince bu kural bütün rapora uygulanır.

`NUM_Announcements` listesini doğrudan okuyabilen kişiler hedef dışında olsalar bile metinleri görebilir. Hedefleme uygulama içinde çalışır. Duyurularda gizli bilgi paylaşmayın. Normal kullanıcılar `NUM_AnnouncementReads` listesinde kendi onay kayıtlarına erişir.

Formatı düzenlerken **Segment Kısa Açıklaması** alanına en fazla 200 karakterlik
bir yönerge yazabilirsiniz. Bu metin ilgili adımda görünür.

### Seçim kodlarına göre ayrı sayaçlar

Formatta **Sıra Numarası** ve en az bir **Seçim Listesi** kullanın. Ayrı sayılacak
her listede **Her seçenek için ayrı sayaç kullan** kutusunu işaretleyip **Uygula**
ve **Kaydet** ile onaylayın. Ayar yalnızca o formatın segmentine aittir.
İşaret yoksa tüm seçimler aynı sayacı kullanır.

Örneğin proje ve disiplin işaretliyse sırasıyla `ABC-MEK-0001`, `ABC-ELK-0001`
ve `ABC-MEK-0002` üretilebilir. Yalnızca proje işaretliyse ikinci numara
`ABC-ELK-0002` olur. Başlangıç, artış ve sıfırlama periyodu her kombinasyona
ayrı uygulanır. Başlangıç değeri değişirse yalnızca ilgili dönemde henüz numara
almamış gruplar yeni değerden başlar. Gruplanmış formatların detayında `current_sequence`
değeri `null` olur.

**Test Et** üzerinden oluşturulan numara da gerçek bir belgedir. İlk başarılı
üretimden sonra işaretler ve işaretli alanların anahtarları kilitlenir.
Önizleme kilitlemez, belge iptali kilidi kaldırmaz. Eski belgeli formatlar
ortak sayaçla devam eder. Gruplandırmayı değiştirmek için formatı kopyalayın.
Kopya kendi sayaçlarıyla başlar. Eski numaralarla çakışmayı önlemek için
ayırt edici bir ön ek veya uygun bir başlangıç değeri seçin.

Etiketleri ve segment sırasını değiştirmek sayaçları etkilemez. Yeni seçenek
kodu yeni bir grup açar. Kaldırılan kod geri eklendiğinde eski sırasına devam eder.

Entegrasyon istemcisinde `context_fields` içindeki `group_sequence: true` işaretli
listeler birlikte sayacı belirler. Üretimde seçim kodlarını `context_data` ile gönderin.

### Kişisel listeler ve segmentler

**Yönetim → Formatlar** ekranında **Seçim Listesi** ekleyip **Düzenle** seçeneğini açın.
Boş listeye 1–100 seçenek ekleyin. Her ad için benzersiz bir kod girin.
Oklarla hem seçenekleri hem de segmentleri sıralayabilirsiniz.

Başlangıçta kapalı olan **Kayıtlı Listeler** bölümünü açın. Yeni bir ad yazıp
**Ekle** ile seçenekleri hesabınıza kaydedin. Mevcut bir adı yazdığınızda
**Ekle** devre dışı kalır. Açılır listeden bir kayıt seçtiğinizde seçenekler
segmente kopyalanır. Segmentin anahtarı, etiketi ve açıklaması korunur.
Seçenekleri veya sıralamayı değiştirince **Güncelle** etkinleşir. **Sil** yalnızca
kişisel listeyi kaldırır. Önceki formatlar ve taslaktaki seçenekler korunur.
Bir formatı görebilen kullanıcılar o formata kopyalanan seçenekleri de görebilir.

**Uygula** segment değişikliklerini taslağa geçirir. **Kaydet** formatı kaydeder.
Kaydedilmemiş değişikliklerle ayrılırken **Düzenlemeye devam et** taslağı korur.
Sekmeyi kapatırken veya yenilerken uyarıyı tarayıcı gösterir.

**Belgeler** ekranında numaraya tıklayarak ayrıntıları açabilirsiniz. **Excel indir**
ile alınan raporda tarih ve saatler Türkiye saatine göre gösterilir. **Oluşturan** alanında
SharePoint hesabının yalnızca kullanıcı adı görünür.

### Kategoriler ve Durumlar

**Yönetim** menüsünde yetkilerinize göre **Formatlar**, **Durumlar** ve
**Kategoriler** sekmeleri görünür. Son açtığınız sekme bu tarayıcıda hesabınız
için hatırlanır. Kategori eklerken veya düzenlerken bir simge arayıp seçebilir
ya da **Simgeyi kaldır** ile seçimi temizleyebilirsiniz.

`categories.manage` yetkisiyle kategorileri ve belge durumlarını düzenleyebilirsiniz.
Yeniden adlandırma mevcut belgelerde ve yeni raporlarda da görünür. Sistem
durumlarının adı ve rengi değişebilir. `active`, `used`, `cancelled` ve `expired`
kodları korunur. Yalnızca `active` geçerli sayılır. Özel durumlar kullanım veya
iptal tarihi oluşturmaz.

Kullanımdaki bir özel durumu silerken belgelerin taşınacağı durumu seçin.
İptal hedefi için `numbers.cancel`, diğer hedefler için `numbers.status` gerekir.
Bir kategoriyi silerken bağlı formatları başka kategoriye taşıyabilir veya
**Kategorisiz** seçebilirsiniz. **Aktar ve sil** öncesinde etkilenecek kayıt
sayısını kontrol edin. Bu işlem belge numaralarını değiştirmez.

### Bakım modu

**Ayarlar → Bakım modu** anahtarını açın, başlığı ve açıklamayı girin.
**Önizle** ile mesajı kontrol edip **Bakımı başlat** ile yayımlayın.
Yönetici ve site sahibi uygulamaya girmeye devam eder. Diğer kullanıcılar
girişte ve yeni işlemlerde bakım mesajını görür. Açık sekmeler 30 saniyede bir
ve ön plana geldiklerinde durumu kontrol eder. Erişimi geri vermek için
anahtarı kapatıp **Erişimi aç** seçeneğini kullanın.

Ayar mevcut `NUM_Settings` listesinde saklanır. Kayıt yoksa erişim açıktır.
Listeyi okuyabilen kullanıcılar önceki mesajı da görebileceğinden hassas bilgi yazmayın.
Bakım modu uygulama arayüzü içindir. Liste izinleri ve bağımsız entegrasyon istemcisi değişmez.

## Veri ve yetki sınırları

[21 teknik listenin görevleri ve tek belge üretimindeki istekler](deployment/KURULUM.md#numaratör-listelerinin-görevleri)

- İlk site sahibi **Sistem ve kurtarma** sayfasında önce salt okunur denetimi görür. `KUR` ile yalnızca uygulamanın işaretli ad alanında listeler, alanlar, dizinler, izin düzeyi, gruplar, başlangıç rolleri ve yayımlama kaydı hazırlanır. Aynı adlı yabancı nesne devralınmaz. Kurulum mevcut kayıtları temizlemez.
- **Site İçeriği → Numaratör** bağlantı listesi site sahiplerine ve `NUM_Admins` grubuna açılır. Kurulum 21 teknik listeyi bağlantılarını doğruladıktan sonra gizler. Liste adresleri, kimlikleri ve izinleri korunur. Gizlemek erişim iznini değiştirmez.
- Site sahipliği, doğrulanmış bireysel atama veya geçerli Everyone erişimi bulunmayan kullanıcılar ana sayfada erişim uyarısı görür. Bağlantı kesilirse **Tekrar dene** ile yeniden giriş yapılır. İstatistikler yalnızca panel yetkisiyle yüklenir.
- 21 teknik liste kullanılır. `Categories`, `Formats`, `FormatVersions`, `Sequences`, `Documents`, `Operations`, `Attachments`, `Users`, `Roles`, `Integrations`, `AuditLogs`, `Settings`, `Profiles`, `SavedLists`, `Favorites`, `SegmentFavorites`, `Feedback`, `FeedbackReads`, `Announcements`, `AnnouncementReads` ve `DocumentStatuses` adlarının tamamı `NUM_` öneki alır. Profil listesine erişimi olan kullanıcılar tüm profilleri okuyabilir. Normal kullanıcılar yalnızca kendi profilini düzenleyebilir. Kişisel listelerde okuma ve düzenleme kayıt sahibiyle sınırlıdır.
- Rol tanımları 17 uygulama izni içerir. SharePoint grupları Readers, Operators, Designers, Uploaders, Downloaders ve Admins liste düzeyinde yetki verir. Üyelik değişikliklerini site sahibi yapar. Kesintide atama beklemede kalır. Kullanıcılar ekranındaki **Eşitle** eylemini kullanın. Site sahipleri ve izin mirasını kesen kurulum hesabı tam denetimi korur.
- **Güven sınırı SharePoint liste izinleridir.** Listeyi okuyabilen veya düzenleyebilen bir kişi doğrudan REST ile uygulamanın daha ayrıntılı kısıtlarını aşabilir. Örneğin ekleri listeleme izni SharePoint katmanında dosyaları okumayı da sağlar. İşlem kayıtları, bekleyen değişiklikler ve günlükler yetkili liste kullanıcılarına görünür. Değiştirilemez kayıt veya güvenilmeyen istemci karşısında satır düzeyinde ayrıcalık gerektiğinde güvenilir bir sunucu bileşeni gerekir.
- Kullanıcının sağladığı `AWCenter_SP2019_Desk_v2.3.zip` paketindeki SharePoint erişim biçimi temel alındı. SHA-256 değeri `1AC8027D3B7D2EE129A9A4A4B9A5FA0F633483CE8B34BFAA94E24ACD3E0967D7`. OData verbose, form özeti, GUID, iç alan adları, ETag, sayfalama ve ek işlemleri TypeScript'e uyarlandı. Her ek, özgün addan bağımsız ayrı bir liste öğesi ve SHA-256 özeti kullanır. AW Center dosyaları pakete dahil edilmez.

## Lookup ve kalıcı kimlikler · şema 13

Şema 13 yükseltmesinde **KUR**, kayıtlı belge tarihlerinden günlük toplamları yeniden
hesaplar. Takvimde bir günü seçtiğinizde o güne ait üretimler ve geçmiş belgeler açılır.
Önceki istemcilerle bekleyen işlemleri bitirip sekmeleri kapatın. Yükseltme sırasında
bağlantı kesilirse **KUR** işlemini tekrarlayın.

Şema 12 mevcut belgeleri ilk revizyon olarak okur. İlk kaydın `NumNumber` değeri
numarayı tüm formatlar için ayırır. Yeni revizyonlar bu anahtara revizyon numarasını ekler.
Numara doğrulaması son revizyonun durumunu, kimlikle sorgulama ilgili kaydı döndürür.

Canlı kurulumu [kurulum rehberine](deployment/KURULUM.md) göre sıfırdan yapın.
Test kurulumundaki listeler ve sayaçlar kullanılmaz. Aynı sitede başka bir
kuruluma ait **Numaratör** bağlantı listesi bulunursa kurulum durur.

Şema 7 her hesap için bir kişisel favori kaydı destekler.
`SavedLists` ve `Favorites` için `NumKey` zorunlu ve dizinlidir.
İlk kayıt için ortak kilit altında boş bir satır ayrılır.
İçerik yalnızca kişisel listeye ETag denetimiyle yazılır.

`Sequences` listesinde
ortak sayaç anahtarı korunur. Ayrı sayaçlarda format kimliğinden sonra alan
anahtarları ve seçilen kodların SHA-256 özeti yer alır.
Durum kodları belgelerin `NumStatus` sütununda kalır. Ad ve renkler `DocumentStatuses`
listesinden okunur. İstemci geçmiş ve detay sorgularında `custom_` ile başlayan
durum kodları alabilir. Durum yazma sözleşmesi `used` ve `cancelled` ile sınırlıdır.

| Liste | Lookup hedefi | Kalıcı anahtar |
| --- | --- | --- |
| Formats | CategoryLookup → Categories | NumCategory |
| Documents | FormatLookup → Formats | NumFormat |
| FormatVersions | FormatLookup → Formats | NumFormat |
| Attachments | DocumentLookup → Documents | NumDocumentKey |
| Users | RoleLookup → Roles | NumRole |

Lookup yerel liste öğesini, UUID hedefteki `NumKey` değerini tanımlar. Kurulum tek değerli, indeksli Lookup bağlantılarında [Restrict silme kuralını](https://learn.microsoft.com/en-us/openspecs/sharepoint_protocols/ms-wssfo3/a437c710-184d-4b4d-a292-4cec25a2825f) denetler. Bu kural bağlı hedefin fiziksel silinmesini engeller. Kategori alanı isteğe bağlıdır. Roller tekil satırlarda gösterilir. Rol kataloğu ve eski belge kimlikleri uyumluluk için korunur.

Geçmiş belgelerde `NumDate` yeni kayıtlar için aktarım zamanını, daha önce tarih girilmiş kayıtlar için belge tarihini tutar. Sıra ve üreten hesap sütunları boştur. Aktarımın kaynağı, zamanı ve yöneticisi `NumData` içinde saklanır.

Belgelerde `NumDocumentNumber`, `NumStatus`, `NumDate`, `NumSequence`, `NumReference`, `NumLogin`, `NumActor` ve SharePoint kişi alanı `GeneratedBy` kullanılabilir. SharePoint görünümüne bu sütunları ekleyebilirsiniz. Rapor ve geçmiş sorguları uygun olduğunda format, durum, kullanıcı, tarih, tam numara ve referans koşullarını sunucuya gönderir. Kısmi numara araması yerel olarak tamamlanır. Yayım sırasında henüz güncellenmemiş sütunlara göre kayıt atlanmaması için daraltma geçici olarak kapatılır.

Uygulama değişikliklerinde kimlikler ve bağlantılar denetlenir. Kurulumda otomatik tam kontrol yapılır. **Sistem ve kurtarma → İlişkileri denetle** aynı denetimi veri yazmadan çalıştırır. Liste sütunları ve JSON verileri birlikte tutulur. Doğrudan düzenleme tutarsızlığa yol açabilir. Çok listeli işlem görünürlüğü Numaratör içinde sağlanır. SharePoint görünümünde hazırlanan satırlar görünebilir. 1.0.x kurulumlarında önce KURULUM.md içindeki yükseltme adımlarını uygulayın.

## Tutarlılık ve işletim

Üretim, durum ve katalog yazmaları tek bir `Sequences/publication` satırının ETag'i ile sıraya girer. Uygulama önce planı saklar, değişecek kayıtları hazırlar ve doğrular. Tek bir sürüm değişikliğiyle grubu görünür kılar. Ardından kayıtları son hâline getirip işlem makbuzunu ve günlüğü tamamlar. Liste düzeyinde fiziksel geri alma yoktur. Üretilmiş belgesi bulunan format silinemez. Silinen formatların kodları korunur. Büyük aktarımların parçaları `Operations` listesinde saklanır. Kesintide yayımlanmamış parçalar tek başına kayıtları değiştirmez.

Toplu üretimde numara çakışması, kayıt anahtarı denetimleri ve sonuç okumaları en fazla 20 GET içeren [SharePoint REST toplu istekleri](https://learn.microsoft.com/en-us/sharepoint/dev/sp-add-ins/make-batch-requests-with-the-rest-apis) ile yapılır. Tek belge üretimi çakışmasız olduğunda tekil okuma kullanır. Yazmalar tekil kalır. Sunucu `_api/$batch` için 404, 405 veya 501 döndürürse o istemci tekil okumalara döner. Eksik veya hatalı alt yanıt üretimi durdurur. Yayımlanmış işlemler için geçmişi kontrol edin.

Kesintide otomatik kilit devralınmaz. Sistem ekranını yalnızca site sahibi ve doğrulanmış Numaratör yöneticisi kullanabilir. Her ikisi de başka bir kullanıcının işlemini kurtarabilir. Yönetici, diğer sekmelerin durduğunu doğruladıktan sonra **Sistem ve kurtarma → KURTAR** ile henüz kaydedilmemiş planı iptal eder veya hazırlanmış işlemi tamamlar. Manuel liste değişikliği ve sürüm uyuşmazlığında önce yetkili incelemesi gerekir. Aynı sekmede aynı istek tekrarlandığında belirsiz üretim yanıtı için tutulan işlem anahtarı yeniden kullanılır. Yeni bir sekmede tekrar üretmeden önce geçmişi denetleyin.

Filtreli geçmiş ve Excel, son kayıt kimliğini sabitleyip en fazla 2.000 kimliklik aralıkları tarar. REST sayfaları en fazla 500 satırdır. Filtreli tam sayımın süresi ve ağ trafiği geçmişle birlikte artar. Excel işlemi tarayıcıdaki bir Worker üzerinde yürür. Tarama sırasında yayımlama sürümü değişirse tutarsız rapor indirilmez. Büyük aktarımları sakin saatlerde yapın.

## AW Center ve diğer uygulamalar

**Entegrasyonlar** ekranında işlem kapsamlarını, izinli aktif formatları ve gerekiyorsa son kullanım tarihini seçin. Kimlik herkese açık bir yapılandırma değeridir. Her çağrıda oturum, rol ve entegrasyon izni denetlenir. İptal bir sonraki çağrıyı engeller.

```js
const web = window._spPageContextInfo.webAbsoluteUrl.replace(/\/$/, '')
const { createNumarator } = await import(web + '/SiteAssets/Numarator/client/numarator.js')
const client = createNumarator(web, integrationId)
const formats = await client.formats()
const preview = await client.preview('EVRAK')
```

`formats()`, `format(code)` ve `preview(code, context)` keşif ve önizleme sağlar. `generate(code, requestKey, input)` tek numara üretir. İş anahtarını ilgili kaynak kayıtta saklayın ve aynı çağrıyı tekrarlarken koruyun. Aktör, entegrasyon ve anahtar aynıysa ikinci üretim yapılmaz. Farklı içerik reddedilir. `context_data` en fazla 8 KiB, `metadata` 16 KiB ve `external_reference` 200 karakter olabilir. `history(filters)`, `document(id)`, `validate(number)` ve `status(id, 'used' | 'cancelled', reason)` sorgu ve durum işlemlerini sağlar. Örnekler `examples/` klasöründedir. Kaynak ağaçtaki `src/sdk.ts` ile derlenmiş `client/numarator.js` aynı sözleşmeyi kullanır.

## Kabul

Yerel sınamalar gerçek çiftlik izinlerini, kurum politikalarını veya ağ hızını kanıtlamaz. Kurulumdan sonra `TEST` onayıyla çalışan sınama kalıcı, ayrı deneme kayıtları oluşturur. Eski ETag, benzersiz anahtar, ek yükleme ve indirme sonuçlarını JSON olarak kaydedin. Ardından farklı Windows hesaplarıyla rol değişimi, aynı formatta eşzamanlı üretim, durum çakışması, ekler ve Excel'i sınayın. Örnek yük hedefi 50 kullanıcı ve 10 eşzamanlı üreticidir. 50 bin ve 500 bin kayıt senaryolarında gerçek süreyi, kaynak kullanımını ve liste eşiğini kurum ortamında ölçün.
