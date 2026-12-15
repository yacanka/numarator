# Belge ayrıntıları ve dosya ekleri

**Belgeler** ekranında belge numarasına tıklayın. Ayrıntı sayfasında oluşturulma bilgileri, mevcut durum, kullanım veya iptal bilgileri, kategori, format ve bu formatta üretilmiş toplam belge sayısı bulunur. Toplam sayıya tıklayarak aynı formattaki belgeleri açabilirsiniz.

## Dosya ekleme

**Belge ekleri** alanına dosyaları sürükleyin veya alana tıklayıp seçin. PDF, DOCX, XLSX, PPTX, JPG, JPEG ve PNG kabul edilir. Her dosya en fazla 25 MiB olabilir. Dosyalar sırayla yüklenir. Bir dosya başarısız olursa diğerleri kaydedilebilir. Bağlantı kesilirse yeniden denemeden önce belgeyi yenileyip ek listesini kontrol edin. Aynı adla gönderilen dosyalar ayrı ekler olarak saklanır.

İzinler **Kullanıcılar → Roller ve Yetkiler** üzerinden yönetilir. Ekleri listelemek için `files.view`, yüklemek için `files.upload`, indirmek için `files.download` gerekir. Tüm ek işlemleri belgeyi görüntüleme izni gerektirir. Ekler özel entegrasyon API'sine açılmaz.

## Kurulum ve yedekleme

Yeni migration'ları uygulayın. `DOCUMENT_STORAGE_ROOT` ayarını uygulama hesabının yazabildiği, web üzerinden sunulmayan, özel bir mutlak dizin olarak belirtin. Windows için örnek ayar aşağıdadır.

```dotenv
DOCUMENT_STORAGE_ROOT=D:/Numarator/BelgeArsivi
```

| Kurulum | Ayar boşsa kullanılan dizin |
|---|---|
| Windows yerel üretim | `NUMARATOR_DATA_DIR` altındaki `documents` |
| Docker | `document_files` biriminin bağlandığı `/app/private_documents` |
| Geliştirme | `backend/private_documents` |

Docker'da farklı bir dizin kullanırsanız Compose içindeki kalıcı birimi aynı hedefe bağlayın ve `appuser` için yazma iznini kontrol edin. Bu dizini Nginx'e bağlamayın. Herkese açık `media`, `static` ve frontend dizinleri kullanılmaz.

Klasörler kategori, format ve belge numarası sırasıyla açılır. Kategorisi olmayan belgeler `Kategorisiz` altında saklanır. Uzun veya dosya sistemine uygun olmayan adlar kısaltılır ve ayırt edici bir ek alır. Fiziksel dosya adında benzersiz kimlik bulunur. İndirmede özgün ad kullanılır. Kategori veya format sonradan değiştirilse de ilgili belgenin ilk ek klasörü korunur.

**Veritabanıyla birlikte dosya kökünü de yedekleyin.** Veritabanında göreli yollar saklanır. Dizin değişikliğinde yüklemeleri durdurun, içeriği aynı alt klasör yapısıyla yeni konuma kopyalayın, ayarı güncelleyin ve uygulamayı yeniden başlatın. Eski bir eki indirerek erişimi kontrol edin. Yüklemede uygulanan tür ve boyut kontrolleri virüs taraması yapmaz.
