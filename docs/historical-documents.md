# Geçmiş belgelerin aktarılması ve hatalı numaraların düzeltilmesi

[GitHub #17](https://github.com/yacanka/numarator/issues/17) için tartışma taslağıdır. Bu özellikler henüz uygulamada kullanılamaz. Mevcut iptal işlemi, durum tekrar değiştiğinde önceki gerekçeyi ve tarihi temizler. Kalıcı bir işlem geçmişi için ek kayıt gerekir.

## Önerilen aktarım akışı

1. Yönetici **Belgeler → Geçmiş belgeleri aktar** ekranında UTF-8 CSV şablonunu indirir. İlk sürümde bir dosya tek bir format ve en fazla 1.000 kayıt içerir. Böylece mevcut üretim kilidi tek format için alınabilir.
2. Önizleme dosyayı kaydetmeden doğrular. Geçerli, yinelenen ve hatalı satırları ayrı sayar. Hataları satır numarası, sütun ve düzeltme önerisiyle gösterir. Dönem bazında mevcut ve önerilen son sıra değerleri onay ekranında görünür.
3. Hatalı satır varsa aktarım başlatılmaz. Kullanıcı dosyayı düzeltip tekrar önizler. Tamamen aynı kaydın tekrar gönderilmesi işlem yapmadan raporlanır. Aynı numaranın farklı bilgilerle gönderilmesi çakışmadır.
4. Onay, dosyanın SHA-256 özeti, format sürümü ve önizlemenin üretildiği kullanıcı ile ilişkilendirilir. Sunucu dosyayı ve yetkiyi tekrar doğrular. Format veya sayaç değişmişse yeni önizleme ister.
5. Sonuç ekranı aktarım kimliğini, eklenen ve atlanan kayıt sayısını, sayaç etkisini gösterir. İşlem kimliği ve dosya özeti ile tekrar denemeler aynı sonucu döndürür. Ham CSV, kişisel veriler ve belge içerikleri uygulama günlüklerine yazılmaz.

### CSV örneği

```csv
format_code,document_number,generated_at,sequence_value,status,external_reference,cancellation_reason
EVRAK,EV-2025-0007,2025-12-30T09:10:00+03:00,7,used,ARSIV-7,
EVRAK,EV-2025-0008,2025-12-30T10:00:00+03:00,8,cancelled,ARSIV-8,Hatalı kayıt
```

- Numara metin olarak korunur. Baştaki sıfırlar kaybolmaz. Boş, 200 karakterden uzun veya formatın doğrulama kuralına uymayan değer reddedilir. Silinmiş veya bilinmeyen formatlar kullanılamaz.
- Saat dilimi içeren ISO 8601 tarih zorunludur. Gelecek tarih kabul edilmez. Dönem hesabında uygulamanın saat dilimi kullanılır. Sıra değeri pozitif tam sayıdır. Tarihsel sıra numaradan tahmin edilmez.
- Durumlar `active`, `used`, `cancelled` ve `expired` olabilir. İptalde gerekçe zorunludur. Kullanım veya iptal tarihi bilinmiyorsa ayrı bir tarih uydurulmaz. Aktarım zamanı işlem geçmişine kaydedilir.
- Dosyada ve veritabanında belge numarası tekilliği ve format/dönem/sıra çakışmaları kontrol edilir. Tarihsel format güncel tanımdan farklıysa sessizce dönüştürülmez. İlgili satırlar incelemeye ayrılır.

## Sayaçlar ve işlem bütünlüğü

Üretimdeki gibi önce `generation_lock()`, sonra `transaction.atomic()` kullanılır. Format ve ilgili sayaçlar tekrar okunur. Tüm belge, aktarım kaydı ve sayaç yazımları birlikte tamamlanır veya geri alınır.

Her dönem için son değer, mevcut sayaçtan ve o dönemde kaydedilmiş en yüksek sıradan küçük olamaz. Yıllık bir formatta 2025 kayıtları 2026 sayacını değiştirmez. Sıfırlanmayan formatta tüm tarihler aynı sayacı kullanır. Başlangıç ve adım kuralları korunur. İptal edilen sıra yeniden dağıtılmaz. Benzersizlik ihlalinde kısmi başarı dönülmez.

Aktarım yapan kişi ve kaynak aktarım kaydına yazılır. Geçmişte belgeyi üreten kişi bilinmiyorsa `generated_by` boş kalır. Mevcut istatistikler belge tarihi üzerinden çalışmaya devam eder.

## Hatalı numaralar

Operatör veya üstü, belgeyi seçer ve gerekçesini girerek iptal eder. Fiziksel silme ve sayaç geri alma sunulmaz. Gerekirse normal üretim akışıyla yeni numara alınır ve eski kayda bağlanır. Yeni üretim başarısız olursa eski iptal korunur. Tekrar denemede ikinci bir düzeltme numarası üretilmemesi için işlem anahtarı kullanılır.

Tüm durum geçişleri için belge, eski ve yeni durum, gerekçe, işlem zamanı, işlemi yapan kullanıcı veya API kimliği ve varsa aktarım/düzeltme bağlantısını taşıyan eklemeli bir geçmiş önerilir. Uygulamada geçmiş kaydını güncelleme ve silme uçları bulunmaz. Tekil, toplu ve özel API işlemleri aynı geçmişi üretir. Gerekçe zorunluluğu ve iptalin geri alınma koşulları mevcut istemcileri etkilediği için ayrıca sürümlendirilir.

## Kabul senaryoları

- Geçmiş yıl, yıl sınırı, artış adımı ve sıfırlanmayan sıra için sonraki üretimi kontrol et.
- Aynı dosyayı iki kez gönder. Aynı anda belge üretilirken aktarımı dene. Tekrarlı numara veya eksik geçmiş oluşmamalı.
- Ortadaki bir satırda hata oluştur. Hiçbir belge veya sayaç değişmemeli.
- İzleyiciyle aktarımı, yetkisiz iptali ve geçmiş değişikliğini dene. İzin verilmemeli.
- İptal, düzeltme ve tekrar denemeden sonra her iki numara ve gerekçeleri geçmişte takip edilebilmeli.
