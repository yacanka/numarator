# Numarator

| Klasör | İçerik |
| --- | --- |
| [django-vue/](django-vue/README.md) | Mevcut Django REST ve Vue uygulaması, Windows Manager, kurulum betikleri ve belgeler |
| [vue-sharepoint/](vue-sharepoint/README.md) | Bağımsız Vue uygulaması, SharePoint Server 2019 liste kurulumu, tarayıcı istemcisi ve dağıtım paketi |
| [releases/](releases/) | Yalnızca en güncel SharePoint ve Django Windows Manager paketleri ile SHA-256 özetleri. |

Kişisel seçim listeleri ve belge durumu yönetimi için [Django geçiş adımlarını](django-vue/README.md#kategoriler-ve-durumlar)
veya [SharePoint kurulum rehberini](vue-sharepoint/deployment/KURULUM.md) izleyin.
SharePoint paketini oluşturmak için `vue-sharepoint` klasöründe `npm ci` ve
`npm run build` çalıştırın. ZIP ve SHA-256 özeti `vue-sharepoint/package/` altına yazılır.

## Ortak uygulama sürümü

Django ve SharePoint aynı uygulama sürümünü kullanır. Depo kökünde
`node scripts/version.mjs` ile sürümleri denetleyin. Yeni sürüm için
`node scripts/version.mjs X.Y.Z` komutunda X.Y.Z yerine hedef numarayı yazın.
Komut iki uygulamanın npm paketlerini, kilit dosyalarını ve SharePoint kurulum
belgelerini birlikte günceller. Git etiketi oluşturmaz ve paket yayımlamaz.

İki arayüz de sürüm etiketini kendi paketinden okur. Dağıtım için iki uygulamayı
aynı kaynak kopyasından yeniden derleyin ve aynı numaralı paketleri birlikte hazırlayın.
Yeni paketleri `releases/` klasörüne eklerken önceki ZIP ve SHA-256 dosyalarını kaldırın.
CI iki güncel ZIP’i ve SHA-256 özetlerini doğrular, eski paket kalırsa hata verir.
Dosya adları `NumaratorManager-windows-x64_vX.Y.Z.zip`
ve `Numarator_SP2019_vX.Y.Z.zip` biçimindedir. Windows Manager paketi kurulum
bağımlılıklarını ayrıca indirir. Django API sözleşmesi ve SharePoint liste şeması
ayrı sürümlendirilir.

## Mevcut uygulamayı çalıştırma

Depo kökündeki `start-local.bat`, `start-prod.bat`, `start-dev.bat`, `start-dev.sh`,
`NumaratorManager.pyw` ve `python launcher.py` komutları Django + Vue uygulamasını başlatır.

Kurulum, test ve paketleme için [uygulama rehberindeki](django-vue/README.md)
komutları `django-vue` klasöründe çalıştırın.

```sh
cd django-vue
python launcher.py setup
python launcher.py check
python launcher.py test
```

Başlatıcının göreli dosya yolları ve paket çıktıları `django-vue/` altında çözülür.
GitHub Actions ve yayımlanmış sürümler depo kökünde kalır.

## Mevcut kurulumdan geçiş

Git yalnızca takip ettiği dosyaları taşır. Başka bir çalışma kopyasını güncellerken
uygulamayı durdurun ve yerel verileri yedekleyin. Eski `backend/` içinde kalan
geliştirme veritabanını, belgeleri ve yerel ayarları ilk çalıştırmadan önce
`django-vue/backend/` altındaki karşılıklarına aktarın. Var olan dosyaların
üzerine yazmayın. Sanal ortamı ve npm bağımlılıklarını yeni konumda kurun.
Windows Manager'ın harici üretim veri dizini değişmedi.

## Format tasarımı

Segment paletindeki yıldız, türü hesabınıza kaydeder. Favoriler seçtiğiniz sırayla en üstte görünür. Yıldızı kaldırıp tekrar eklerseniz tür favorilerin sonuna taşınır. Format kartında ve düzenleyicide dinamik alanın etiketi (örneğin `[Birim]`), üretimde ise varsayılan veya girdiğiniz değer görünür.

Dinamik Alan ve Rastgele segmentlerinde birden fazla karakter tipi seçebilirsiniz. **Büyük harfler** A–Z ile Ç, Ğ, İ, Ö, Ş ve Ü harflerini kapsar. **Özel karakterler** seçildiğinde küme alanını boş bırakırsanız varsayılan noktalama işaretleri ve simgeler kullanılır. Örneğin yalnızca tire ve alt çizgi için `-_` girin. Rakamlar gibi diğer seçimleriniz de geçerli kalır.

**Gelişmiş** tek başına seçilir. Regex tüm değeri ve uzunluğunu belirler. Sabit metin, karakter sınıfları ve sınırlı tekrarlar desteklenir. Örneğin `[A-ZÇĞİÖŞÜ]{2}[0-9]{4}` deseni `ŞB1234` ile eşleşir. `[A-Z]` yalnızca ASCII harflerini kapsar. Sonuç 1–20 karakter olmalıdır. Regex boşsa dinamik alan 1–10 karakter kabul eder, rastgele segment A–Z ve 0–9 arasından 6 karakter üretir. Eski karakter seçeneklerini kullanan kayıtlar düzenleyicide **Yeni karakter kurallarına geç** ile dönüştürülebilir.

Güncellemede Django veritabanı geçişlerini çalıştırın. SharePoint'te site sahibi olarak **KUR** ile eksik listeleri ve izinleri tamamlayın.

## Geri bildirim

**Ayarlar** altındaki **Geri Bildirim** ekranında istek, şikâyet, hata veya öneri gönderebilir, kendi mesajlarınızı ve yanıtları görebilirsiniz. Bir sonraki girişte yeni yanıtlar duyurulardan sonra beşer saniye gösterilir. Bildirimi erken kapatabilirsiniz.

Django'da süper kullanıcılar, SharePoint'te site sahipleri gelen kutusunu yönetir. Diğer uygulama yöneticilerine sekme gösterilmez. Hazır yanıt göndermek mesajı okundu olarak işaretler. Silme onaylandığında içerik ve yanıtlar iki taraftan kaldırılır, bekleyen bildirimler iptal edilir.

## Geçmiş belgeler

Yönetici olarak **Belgeler → Belge ekle** ekranında bir format seçin. Her satıra bir belge numarası girin veya Excel'den numaraları başlıksız tek sütun halinde yapıştırın. Bir defada en fazla 100 belge ekleyebilirsiniz. Baştaki sıfırları korumak için Excel'de numara sütununu metin olarak biçimlendirin.

**Önizle** ile aynı gruptaki tekrarları ve iptal edilmiş belgeler dahil kayıtlı numaraları kontrol edin. Hatalı satırları düzeltip tekrar önizleyin. Kaydederken numaralar yeniden denetlenir ve grup birlikte kaydedilir. Yanlış bir kaydı iptal edin. Geçmiş belge için doğru numarayı elle ekleyin, yanlış üretilen bir belge için yeni numara üretin. İptal edilen numara ayrılmış kalır.

Aktarım sayacı değiştirmez. Sayaç 120 iken 150 eklenirse üretim 121'den devam eder ve 150'ye gelince kayıtlı numarayı atlar. Belgeler ve Excel'de kaynak, aktaran kişi ve aktarım tarihi yer alır. Yeni kayıtlarda eklenme tarihi kullanılır. Önceden girilmiş belge tarihleri korunur.

Dashboard takvimi ve günlük, haftalık, aylık belge sayıları geçmiş aktarımları da içerir. Takvimde bir gün seçtiğinizde **Belgeler** o günün kayıtlarını gösterir. Tarihleri değiştirebilir, filtreleri temizleyebilir veya yetkiniz varsa sonucu Excel'e aktarabilirsiniz. Geçmiş aktarımlar Son üretimler ve Kullanım Analizi'ne dahil edilmez.
