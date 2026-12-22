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

Yeni dinamik alanlarda en kısa ve en uzun değeri belirleyin. Birden çok karakter türü seçerseniz her birinin karakterlerini kullanabilirsiniz. Küçük harf kullanılamaz. Dinamik alanda ve rastgele segmentte isteğe bağlı desen sabit metin, karakter sınıfı ve sınırlı tekrar kabul eder. Örneğin `[A-Z]{2}[0-9]{4}` altı karakterle `AB1234` gibi bir sonuç verir. Desen ve uzunluk birbiriyle uyumlu olmalıdır. Eski tanımlar yeni kurallara geçirilene kadar eski davranışlarını korur.

Güncellemede Django veritabanı geçişlerini çalıştırın. SharePoint'te site sahibi olarak **KUR** ile eksik listeleri ve izinleri tamamlayın.

## Geri bildirim

**Ayarlar** altındaki **Geri Bildirim** ekranında istek, şikâyet, hata veya öneri gönderebilir, kendi mesajlarınızı ve yanıtları görebilirsiniz. Bir sonraki girişte yeni yanıtlar duyurulardan sonra beşer saniye gösterilir. Bildirimi erken kapatabilirsiniz.

Django'da süper kullanıcılar, SharePoint'te site sahipleri gelen kutusunu yönetir. Diğer uygulama yöneticilerine sekme gösterilmez. Hazır yanıt göndermek mesajı okundu olarak işaretler. Silme onaylandığında içerik ve yanıtlar iki taraftan kaldırılır, bekleyen bildirimler iptal edilir.

## Geçmiş belgeler

Yönetici olarak **Belgeler → Geçmiş belge ekle** ekranında bir format seçin. Bir defada en fazla 100 satır girebilir veya Excel'den başlıksız iki sütun yapıştırabilirsiniz. İlk sütuna belge numarasını, ikinciye belge tarihini (`05.03.2021` veya `2021-03-05`) yazın. Baştaki sıfırları korumak için Excel'de numara sütununu metin olarak biçimlendirin. Geçerli tarihler 01.01.1900 ile İstanbul'da bugün arasındadır.

**Önizle** ile aynı gruptaki tekrarları ve iptal edilmiş belgeler dahil kayıtlı numaraları kontrol edin. Hatalı satırları düzeltip tekrar önizleyin. Kaydederken numaralar yeniden denetlenir ve grup birlikte kaydedilir. Yanlış bir kaydı iptal edin. Geçmiş belge için doğru numarayı elle ekleyin, yanlış üretilen bir belge için yeni numara üretin. İptal edilen numara ayrılmış kalır.

Aktarım sayacı değiştirmez. Sayaç 120 iken 150 eklenirse üretim 121'den devam eder ve 150'ye gelince kayıtlı numarayı atlar. Belgeler ve Excel'de kaynak, aktaran kişi ve aktarım tarihi yer alır. Tarih filtresi belgenin kendi tarihine göre çalışır. Geçmiş belgeler toplam belge sayısına girer. Son üretimlerde, üretim takviminde ve Kullanım Analizi'nde sayılmaz.
