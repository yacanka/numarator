# Numarator

Numarator, tanımlı formatlardan atomik ve izlenebilir belge numaraları üreten Django REST + Vue uygulamasıdır.

Önceki DocNumber sürümünden geçişte kayıtlı tema korunur.
**Ayarlar** ekranında seçtiğiniz tema tarayıcıda `numarator_theme` anahtarıyla saklanır.
Oturum uyumluluğu için mevcut `dn_` çerez adları korunur. `.env.example` yeni
kurulumlarda veritabanı ve kullanıcı adı olarak `numarator` önerir; mevcut
kurulumların `DB_NAME` ve `DB_USER` değerlerini değiştirmek gerekmez.

- Tarayıcı arayüzü API'si: `/api/v1/`
- Dış uygulamalar için özel API: `/api/private/v1/`
- OpenAPI şeması: `/api/schema/`
- Swagger arayüzü: `/api/docs/`

Dış uygulama entegrasyonunun kimlik doğrulama, endpoint, idempotency, hata ve güvenlik ayrıntıları için [Özel API entegrasyon rehberine](docs/private-api.md) bakın.

Django 5.2 LTS geçişi, mevcut kurulumlar ve offline paketlerin yenilenmesi için
[yükseltme notlarına](docs/django-upgrade.md) bakın.

[13 Aralık 2026 sürüm notları ve yükseltme adımları](docs/release-2026-12-13.md)

## Kullanıcılar ve belge işlemleri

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

2.8.0 yükseltmesinde `documents.0007_document_names_and_revisions` mevcut kayıtları
boş adla Rev. 1 olarak korur. İlk yeni revizyondan sonra eski şemaya doğrudan dönmek
aynı numaralı satırlar yüzünden mümkün olmayabilir. Yükseltmeden önce veritabanını yedekleyin.

Yalnızca yöneticiler sol menüdeki **Yönetici** grubunu görür. Bu gruptan
**Kullanım Analizi**, **Entegrasyonlar**, **Duyurular** ve **Kullanıcılar**
ekranlarına ulaşabilirsiniz. **Entegrasyonlar** bağlantısı **API Anahtarları** ekranını açar.

Güncellemede backend bağımlılıklarını kurun, bekleyen migration’ları uygulayın ve arayüzü yeniden derleyin.
Excel raporları için `openpyxl` gerekir. Çevrimdışı kurulum paketini de yenileyin.
Native Windows kurulumunda önce yedek alın, servisi durdurun ve `start-prod.bat --prepare`
çalıştırın. Geliştirmede `python launcher.py dev --migrate` kullanılabilir.

2.9.0 ile gelen `core.0007_archived_account` geçişi kaldırılan hesapları işaretler.
**Kullanıcılar → Kaldır** hesabın girişini kapatır, API anahtarlarını ve oluşturduğu
bekleyen davetleri iptal eder. Belgeler ve geçmiş eski kullanıcı adına bağlı kalır.
Aynı e-posta adresine yeniden davet gönderebilirsiniz. Kayıtta farklı bir kullanıcı
adı gerekir. Geçici olarak erişimi durdurmak için hesabı pasife alın.

**Kullanıcılar → Roller ve Yetkiler** ekranında bir rol oluşturabilir, kopyalayabilir,
izinlerini değiştirebilir veya kaldırabilirsiniz. Kullanıcı başına tek rol atanır.
Kullanıcısı veya bekleyen daveti olan bir rolü kaldırırken hedef rol seçin.
Varsayılan rol kaldırılırsa hedef rol aynı zamanda yeni varsayılan olur.
Son standart rol, Yönetici ve Süper Yönetici kaldırılamaz.
Sunucu değişiklikleri sonraki istekte denetler. Açık bir oturumda menüleri
yenilemek için sayfayı yeniden yükleyin.

| Başlangıç rolü | İlk kurulumdaki yetkiler |
|---|---|
| İzleyici | Dashboard, formatlar, belgeler, numara doğrulama ve kopyalama |
| Operatör | Tekli numara üretimi, panel, belgeler, filtreler, durum değiştirme, iptal, Excel raporları ve dosya ekleri |
| Format yöneticisi | Operatör yetkileri, toplu numara üretimi, format, kategori ve belge durumu yönetimi |
| Yönetici | Format yöneticisi yetkileri, kullanıcılar, davetler ve kendi API anahtarları |

Rol atanmamış hesaplar varsayılan rolü kullanır. İlk kurulumda bu rol **İzleyici** olur. Yönetici erişimi Django
`is_staff` alanını kullanır. Yalnızca süper yönetici yönetici rolünü verebilir veya
geri alabilir. Rol düşürmek aktif hesapların API anahtarlarını iptal etmez.
Hesabı pasifleştirmek bu hesabın anahtarlarıyla erişimi de durdurur.

**Kullanıcılar → Kullanıcı davet et** ile e-posta ve rol seçin. Tek kullanımlık
bağlantı 48 saat geçerlidir. Bekleyen davetlerde **Göster** ile bağlantıyı tekrar
açıp kopyalayabilirsiniz. Yönetici davetini yalnızca süper yönetici açabilir.
Eski sürümde veya farklı bir imzalama anahtarıyla oluşturulan bağlantı yeniden
gösterilemez. Gerekirse daveti iptal edin ve yeni davet oluşturun. Bağlantıyı
güvenli bir kanaldan paylaşın. Alıcı bağlantıya sahip olduğu için kayıt olabilir,
ayrıca e-posta doğrulaması yapılmaz. Alıcının erişebildiği HTTPS adresinden davet
oluşturun. `localhost` bağlantıları başka bir bilgisayarda sunucunuza ulaşmaz.

**Üretim** menüsünde aktif bir format seçin. Liste seçenekleri ve düzenlenebilir
alanlar sırayla açılır. Önceki adımın başlığına tıklayarak girişinizi değiştirebilirsiniz.
Önizlemede sayaç ve kontrol basamağı için `#`, rastgele karakterler için `X` görünür.
**Numara Üret** bir belge oluşturur. **Aynı formatla tekrar** son girişlerinizi
korur ve yeni bir numara için yeniden onayınızı bekler. Toplu üretim için
**Yönetim → Formatlar → Oluştur** seçeneğini kullanın. **Toplu numara üret**
izni 2–100 adet için gereklidir. Operatör **Üretim** ekranından tek numara
üretir ve **Yönetim** menüsünü görmez.

Güncellemede `core.0004_bulk_generation` geçişi, numara üretme izni olan
**Format yöneticisi** rolüne toplu üretimi ekler. Özel rollere otomatik
olarak verilmez. Gerekirse **Kullanıcılar → Roller ve Yetkiler** ekranından tanımlayın.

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

**Belgeler → Oluşturan** alanında **Ben** seçeneği, hesabınıza bağlı
entegrasyonların ürettiklerini de getirir. Bir kullanıcı arayabilir veya
**Tüm kullanıcılar** seçeneğine dönebilirsiniz. Filtre seçimleri aynı hesap
ve tarayıcıda korunur. Numara ve belge adı araması sekme kapatılınca silinir.
**Filtreleri temizle** kayıtlı filtreleri sıfırlar. Format bağlantıları
kayıtlı filtrelerinizi değiştirmez.

Güncellemede `python manage.py migrate` ile `formats.0007_format_display_order` ve `documents.0005_document_note` dahil bekleyen geçişleri uygulayın.

### Duyurular ve Kullanım Analizi

Admin **Duyurular** ekranında başlık, metin, tür, hedef kitle, gösterim sıklığı ve isteğe bağlı yayın tarihlerini belirler. Tarihler Türkiye saatine göredir. Başlangıcı boş olan aktif duyuru hemen yayımlanır. Bitiş boşsa admin pasife alana kadar yayında kalır. Hedef olarak tüm hesaplar, birden fazla rol veya belirli kullanıcılar seçilebilir.

Girişte duyurular tek pencerede sırayla görünür. Son sayfadaki **Tümünü Okudum** düğmesi gösterilen duyuruları hesabınızda onaylar. Onay vermeden kapatırsanız uygun duyurular bir sonraki girişte tekrar gösterilir. Onaydan sonra **Bir kez**, **Günde bir kez** veya **Her girişte** kuralı uygulanır. Düzenlenen duyurunun yeni sürümü tekrar gösterilir. Bakım ve devre dışı sayfası duyurulardan bağımsızdır.

**Kullanım Analizi** yalnızca adminlere açıktır. Dönem, format, kategori, kullanıcı ve kaynak filtrelerini seçip **Uygula** düğmesine basın. İlk açılışta son 30 gün önceki 30 günle karşılaştırılır. Karşılaştırma için özel tarihler de girebilirsiniz. Seçilen dönemde oluşturulan her revizyon, iptal edilenler dahil, bir kez sayılır. Durum oranları güncel duruma göredir. Kullanıcı tablosu sadece arayüz üretimlerini içerir. Kullanıcı seçilince bu kural bütün rapora uygulanır.

Formatı düzenlerken **Segment Kısa Açıklaması** alanına en fazla 200 karakterlik
bir yönerge yazabilirsiniz. Bu metin ilgili adımda görünür.

**Belgeler** ekranında mevcut sayfadan en fazla 100 kayıt seçebilirsiniz.
**Toplu İşlemler** menüsü numaraları liste sırasıyla kopyalar veya onayla durumlarını
değiştirir. Bir kayıt değişmişse tüm güncelleme geri alınır ve liste yenilenir.

**Excel indir** seçeneği tüm belgeler, mevcut filtreler, tek format veya tek
kategori için sayfa sınırı olmadan rapor üretir. Belge numarasına tıklayarak
ayrıntıları ve dosya eklerini açabilirsiniz. [Arşiv dizini ve yedekleme](docs/document-attachments.md)
ayarlarını ilk yüklemeden önce kontrol edin.

[Geçmiş belge aktarımı ve hatalı numaralar için tasarım önerisi](docs/historical-documents.md)

### Bakım modu

Güncellemede `core.0003_maintenancesettings` migration’ını uygulayın. Bakım modu
başlangıçta kapalıdır. **Ayarlar → Bakım modu** anahtarını açın, başlığı ve
açıklamayı girin. **Önizle** ile mesajı kontrol edip **Bakımı başlat** ile yayımlayın.
Mesaj giriş yapmadan da görülebildiği için hassas bilgi yazmayın.

Bakım sırasında yönetici **Yönetici girişi** ile oturum açabilir. Diğer kullanıcıların
giriş, davetle kayıt ve uygulama istekleri engellenir. Açık sekmeler 30 saniyede bir
ve ön plana geldiklerinde durumu kontrol eder. Özel entegrasyon API’si çalışmaya
devam eder. Erişimi geri vermek için anahtarı kapatıp **Erişimi aç** seçeneğini kullanın.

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
ile alınan raporda tarih ve saatler Türkiye saatine göre gösterilir.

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

**Yükseltme.** Veritabanını yedekleyin. Yeni ön yüzü açmadan önce mevcut kurulum
yöntemiyle `formats.0004` ve `documents.0004` migration'larını uygulayın.
Geliştirme ortamında `backend` klasöründe sanal ortamın Python'u ile
`python manage.py migrate` çalıştırın. Eski durum kodları korunur ve durum
tanımlarına bağlanır. Uygulama API'sinde `/api/v1/saved-lists/` kişisel listeleri,
`/api/v1/document-statuses/` durum tanımlarını yönetir.

## Windows'ta hızlı başlangıç

**Numarator Manager**, Local ve native SQLite + HTTPS Prod profillerini
masaüstünden yönetir. EXE kullanımı, paket kaynakları, arşivler ve Windows
dağıtımını oluşturma adımları [Manager rehberinde](docs/windows-manager.md) yer alır.

Python 3.11+, Node.js 20+ ve npm kurulu, internet erişimi olan bir bilgisayarda
proje kökündeki `start-local.bat` dosyasına çift tıklayarak yerel geliştirmeyi;
`start-prod.bat` dosyasına çift tıklayarak native SQLite ile HTTPS production'ı
başlatabilirsiniz. İlk kurulum gerekli bağımlılıkları hazırlar ve yönetici hesabı
için yönlendirir; tarayıcı servisler doğrulandıktan sonra açılır.

Yerel varsayılan portlar API için `8000`, arayüz için `5173`'tür;
`start-local.bat --configure` ile değiştirilebilir. Production ilk açılışta IPv4,
port (varsayılan `443`) ve harici PEM TLS sertifika/anahtar yollarını ister.
Env ve production verileri `%LOCALAPPDATA%\Numarator` altında korunur.
Normal production açılışı kurulum, derleme veya migration yapmaz; güncellemede
servisi durdurup mevcut veriyi yedekledikten sonra `start-prod.bat --prepare`
çalıştırın. Ayrıntılar için [Windows hızlı başlangıç rehberine](docs/windows-quickstart.md) bakın.

## Yerel geliştirme

Backend kaynak kodu `backend/`, frontend kaynak kodu `frontend/` altında bulunur.
Python sanal ortamı `backend/.venv/` konumunda oluşturulur.

`SECRET_KEY`, ortam değişkeninden veya `backend/.env` dosyasından okunur ve en az
32 bayt olmalıdır. Production için kriptografik olarak rastgele bir anahtar
tanımlamak zorunludur. Geliştirmede değer boşsa ilk açılışta rastgele bir anahtar
`backend/.dev-secret-key` dosyasına yazılır ve sonraki açılışlarda yeniden kullanılır.
Bu dosya Git'e ve offline paketlere alınmaz. Anahtarı değiştirmek veya yerel anahtar
dosyasını silmek mevcut JWT ve oturumları geçersiz kılar; yeniden giriş gerekir.

Proje kök dizinindeki Numarator'a özel launcher bağımlılık kurulumunu, kontrolleri,
testleri, geliştirme servislerini ve offline paketlemeyi yönetir:

```bash
python launcher.py setup
python launcher.py check
python launcher.py test
python launcher.py dev --migrate
```

`dev` komutunda migration yalnızca `--migrate` açıkça verildiğinde uygulanır.
Backend `http://127.0.0.1:8000`, frontend `http://127.0.0.1:5173` üzerinde açılır.

Ön yüz testleri için Node.js 22.14+ kullanın.
Geliştirme kurulumu yerel HTTPS testlerinin bağımlılıklarını da içerir.
Python profilleri ortak `backend/requirements/constraints.txt` sürümlerini kullanır.
Bağımlılıklar değiştiğinde kurulumu ve çevrimdışı paket hazırlığını yenileyin.
`python launcher.py test` yerel HTTPS ve proxy testlerini de çalıştırır.
CI ayrıca Chromium, Docker, PostgreSQL ve Redis ile doğrulama yapar.

### Numaralandırma ve istatistikler

- **Seçim Listesi** için bir anahtar ve her satırda ad ile benzersiz kod tanımlayın.
  Örneğin `birim` anahtarında Muhasebe seçildiğinde numaraya `MH` yazılır.
  Seçenekler formata kopyalanır. Tekil veya toplu üretimde seçim zorunludur.
- **Kullanıcı Kodu** oturumdaki kullanıcı adını aynen yazar. Özel API’de
  anahtar sahibinin adı kullanılır. Bu formatla üretilen her numarada kullanıcı
  adı görülebileceği için formatı paylaşırken bunu dikkate alın.
- Tek sıra segmenti `sequence` için sıfırlama periyodunu formatta seçin.
  Yıllıkta yıl, çeyreklikte yıl ve çeyrek veya ay, aylıkta yıl ve ay,
  günlükte tam tarih gerekir. Haftalıkta `IYYYWW` (ISO hafta yılı ve haftası),
  `IYYY` ile `WW` birlikte veya tam tarih kullanın. Örneğin 30 Aralık 2024,
  2025’in ilk ISO haftasındadır. `WW` artık ISO haftasını gösterir.
  `formats.0003_single_sequence` eski yıllık sıra segmentlerini dönüştürür.
  Mevcut sayaçlar ve üretilmiş numaralar korunur.
- Adım değişikliği sıradaki numaradan itibaren geçerlidir. Silinen
  formatların kodları saklı kalır. Varsayılan değeri olmayan bağlam
  alanları üretim sırasında zorunludur.
- İstatistikler yapılandırılmış saat dilimini kullanır. Hafta pazartesi
  başlar. Aktivite takvimi bugün dahil son 12 ayı gösterir.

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

Yükseltmede üretimi durdurup veritabanını yedekleyin. Yeni sürümle
`python manage.py migrate` çalıştırın. `formats.0005_grouped_sequences`
mevcut sayaçlara boş grup anahtarı atar. Gruplu üretim başladıktan sonra
eski sürüme dönmeniz gerekirse uygulama ve veritabanını aynı yedekten geri yükleyin.

### Geliştirme portları

AW Center gibi ikinci bir Django/Vue uygulamasıyla aynı anda çalıştırmak için:

```bash
python launcher.py dev --backend-port 8100 --frontend-port 5174 --migrate
```

Bu durumda Numarator backend `http://127.0.0.1:8100`, arayüz
`http://127.0.0.1:5174` üzerinde çalışır. Launcher Vite proxy'sini ve development
CSRF/CORS origin'lerini seçilen portlarla eşler; dolu veya aynı portlarla
başlatmayı reddeder. Development cookie'leri `dn_csrftoken` ve `dn_sessionid`
adlarını kullanır, böylece aynı hosttaki diğer uygulamanın oturumunu etkilemez.

Eski geliştirme kısayolları da kullanılabilir. macOS/Linux üzerinde:

```bash
./start-dev.sh
```

Windows üzerinde:

```bat
start-dev.bat
```

Başlatıcı backend bağımlılıklarını ve frontend paketlerini kurar, Django kontrollerini/migration'ları çalıştırır ve iki servisi başlatır.

## Launcher ile HTTPS production

AW Center benzeri doğrudan HTTPS çalıştırma için ayrı native profil bulunur:

```bash
python launcher.py setup --environment production
python launcher.py prod --help
```

`prod`, harici env/TLS dosyalarıyla Vue arayüzünü ve API'yi tek HTTPS adresinde
sunar. SQLite verisi repository dışında tutulur; mevcut Docker/PostgreSQL/Redis
profili korunur ve veriler otomatik taşınmaz. İlk kurulum, sertifika, yönetici
hesabı, offline production ve yeniden başlatma adımları için
[HTTPS launcher rehberine](docs/launcher-production.md) bakın.

Mevcut Docker/PostgreSQL kurulumu için [Docker HTTPS production rehberine](docs/docker-production.md) bakın.

## Offline kurulum

Offline bağımlılıkları internet erişimi olan ve hedef bilgisayarla aynı işletim sistemi,
mimari ve Python minor sürümüne sahip bir bilgisayarda hazırla:

```bash
python launcher.py prepare-offline
python launcher.py package-offline
```

Paketleme mevcut ZIP dosyasının üzerine yazmaz. Yeni bir ad için `python launcher.py package-offline --output yeni-paket.zip` kullanın.

Üretilen `numarator-offline.zip` hedef bilgisayarda açıldıktan sonra:

```bash
python launcher.py setup --mode offline
python launcher.py dev --migrate
```

Yalnız frontend bağımlılıkları hazırlanacak/kurulacaksa her iki tarafta da aynı scope
kullanılmalıdır. Kaynak kodun tamamı ZIP'te kalır:

```bash
python launcher.py prepare-offline --skip-backend
python launcher.py package-offline --skip-backend
python launcher.py setup --mode offline --skip-backend
```

`prepare-offline`, npm cache'ini geçici ve temiz bir kurulum dizininde doldurur ve ikinci
bir tamamen offline `npm ci` ile doğrular. Böylece eksik cache paketleri ZIP oluşturulmadan
önce tespit edilir. `node_modules`, sanal ortam, veritabanı, log ve `.env` dosyaları pakete
alınmaz.
