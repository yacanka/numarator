# Favoriler, son üretimler ve belge filtreleri

Kullanıcı sık kullandığı formatlara Üretim ekranının en üstünden ulaşabilecek. Dashboard’da kendi üretimleriyle genel geçmiş arasında geçiş yapabilecek. Belgeler’e döndüğünde tarayıcı filtrelerini hatırlayacak.

## Kapsam

- **Favorilerim.** Üretim ekranında her format kartının köşesinde bir yıldız olacak. Yıldıza basılınca format kullanıcının favorilerine eklenecek ve kart listenin başına taşınacak.
- **Hesaba bağlı favoriler.** Kullanıcı aynı sisteme başka bir cihazdan veya tarayıcıdan giriş yaptığında kendi favorilerini görecek. Aynı cihazda farklı hesapların favorileri birbirine karışmayacak.
- **Son Ürettiklerim.** Dashboard’daki ilk sekmede yalnızca oturum açan kullanıcının Numaratör arayüzünden yaptığı tekli ve toplu üretimler görünecek. Aynı hesap adına çalışan entegrasyonların ürettiği numaralar bu listeye girmeyecek.
- **Tüm Son Üretilenler.** İkinci sekmede kullanıcının görüntüleyebildiği en son kayıtlar yer alacak. Buna tüm kullanıcıların arayüzden ve entegrasyonlardan yaptığı üretimler dahil olacak.
- **Toplu üretim.** Her numara kendi satırında görünecek. Bu kural eski ve yeni kayıtlar için aynı olacak.
- **Belgeler’de kullanıcı filtresi.** Kullanıcı kendisini veya başka bir kullanıcıyı seçebilecek. Sonuçlara seçilen hesap adına çalışan entegrasyonların ürettiği belgeler de dahil olacak.
- **Filtre hafızası.** Belgeler ekranındaki filtreler kullanılan tarayıcıda saklanacak.
- Django ve SharePoint sürümlerinde aynı kullanıcı deneyimi hedefleniyor. Görsel tasarımı uygulama ekibi belirleyecek.

## Onaylanan tasarım

### Üretim

Kartın sağ üst köşesindeki boş yıldız seçilince altın rengiyle dolacak. Yıldıza basmak üretimi başlatmayacak. Yıldıza tekrar basmak favoriyi kaldıracak ve formatı normal sırasına döndürecek.

Arama ve kategori filtreleri korunacak. Eşleşen formatlar sayfalara ayrılmadan önce en son yıldızlanan kart başa alınacak. Örneğin 101. kart favoriye eklendiğinde ilk sayfanın başında görünecek.

Django’da kullanıcı ile format arasındaki ilişki veritabanında saklanacak. SharePoint’te her kullanıcının kendi öğelerini okuyup yazabildiği bir favori listesi kullanılacak. Bu yöntem mevcut kurulumlarda Django veritabanının güncellenmesini ve SharePoint’te yeni listenin kurulmasını gerektirir.

### Dashboard

Özet kartlarının altında **Son Ürettiklerim** seçili açılacak. Her sekmede en yeni beş numara, format adı, üretim zamanı ve kopyalama düğmesi yer alacak. **Tüm Son Üretilenler** sekmesinde oluşturan kişi de görünecek. Belgeler ekranındaki kayıtlı filtreler bu iki sekmeyi etkilemeyecek.

[Django](django-vue/backend/apps/documents/filters.py) ve [SharePoint](vue-sharepoint/src/domain/queries.ts) kayıtları üreten kişinin kimliğiyle filtreleyebiliyor. Standart operatörün panel ve belge görüntüleme yetkileri var. Kart bu iki yetki birlikte varsa gösterilecek. Oturum kimliği alınamazsa başka hesapların kayıtlarını gösterebilecek bir sorgu yapılmamalı.

Kullanıcı ve üretim kaynağı filtreleri en yeni beş kayıt seçilmeden önce uygulanmalı. [Django](django-vue/backend/apps/integrations/services.py) entegrasyon anahtarını `source_credential` alanına, [SharePoint](vue-sharepoint/src/domain/integration.ts) ise entegrasyon kimliğini `channel` alanına yazıyor. Geçmişte kaynak bilgisi kaybolmuş kayıtlar varsa bunların kaynağı kesin olarak belirlenemeyebilir. Mevcut kayıtlar değiştirilmemeli.

### Belgeler

Aranabilir **Oluşturan** filtresinin başında **Tüm kullanıcılar** ve **Ben** seçenekleri yer alacak. Diğer seçenekler, görüntülenebilir belgelerin sahiplerinden alınacak. Aynı adlı kullanıcıların kayıtları hesap kimliğine göre ayrılacak. Kullanıcı yönetimi izni gerekmeyecek. Excel’de **Mevcut filtreler** seçimi de oluşturan filtresini kullanacak.

[Django](django-vue/frontend/src/views/DocumentsView.vue) ve [SharePoint](vue-sharepoint/src/views/DocumentsView.vue) için durum, kategori, format ve oluşturan seçimleri site ve hesap bazında tarayıcıda saklanacak. SharePoint’teki tarih aralığı da korunacak. Paylaşılan cihazlarda belge numarası araması yalnızca sekme açıkken hatırlanacak.

Normal açılışta geçerli filtreler ilk sayfaya uygulanacak. **Filtreleri temizle** kayıtlı tercihleri de sıfırlayacak. Doğrudan bir format bağlantısı açılırsa eski filtreler geçici olarak devre dışı kalacak. Bağlantı, kayıtlı tercihleri değiştirmeyecek. Satır seçimleri ve doğrulama sonuçları kaydedilmeyecek.

## Üretim kaynağına göre görünürlük

**Son Ürettiklerim** kullanıcının arayüzde yaptığı işlemleri gösterir. **Belgeler → Ben** aynı hesaba ait tüm üretimleri kapsar. Aşağıdaki örnekler, kullanıcının belgeyi görme yetkisi olduğu ve kaydın ilgili tarih ve sıralama koşullarına uyduğu durumlar için geçerlidir.

| Örnek işlem | Son Ürettiklerim | Tüm Son Üretilenler | Belgeler → Ben |
| --- | --- | --- | --- |
| Kullanıcı ekrandan bir numara üretti. | Görünür | Görünür | Görünür |
| Aynı hesapla çalışan entegrasyon bir numara üretti. | Görünmez | Görünür | Görünür |
| Başka bir kullanıcı numara üretti. | Görünmez | Görünür | Görünmez |
| Başka bir hesaba bağlı entegrasyon numara üretti. | Görünmez | Görünür | Görünmez |

## Doğrulama ve dağıtım

- İki hesap ve iki tarayıcıyla favorilerin hesaplar arasında karışmadığını ve aynı hesapta korunduğunu doğrula. Yıldızı klavyeyle ve dokunarak dene. Kayıt başarısız olursa önceki sıra korunmalı ve kullanıcı uyarılmalı.
- Birden fazla sayfada favori ekleme, kaldırma, arama ve kategori filtrelerini dene. Üretime kapalı formatların favori olduklarında da listelenmediğini doğrula.
- İki sekmeyi boş geçmiş, beşten fazla kayıt, toplu üretim, entegrasyon ve sınırlı yetkili hesaplarla dene. Sekme değiştiğinde önceki sonuçların görünmediğini ve kopyalanan numarayı kontrol et.
- Belgeler’de kendini ve bir başka kullanıcıyı seçerek sonuçları ve Excel çıktısını karşılaştır. Yenileme, tarayıcıyı kapatıp açma, hesap değiştirme, filtreleri temizleme ve doğrudan format bağlantısı senaryolarını dene.
- SharePoint yükseltmesinde yeni listenin kişisel erişim ayarlarını doğrula. [Şema geçişinde](vue-sharepoint/src/domain/integrity.ts) yöneticinin daha önce kaldırdığı toplu üretim yetkisi yeniden verilmemeli.
- Django veritabanı geçişini ve SharePoint kurulumunu test et. Sürümleri birlikte güncelle ve iki dağıtım paketini aynı kaynak kopyasından hazırla.
