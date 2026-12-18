# SharePoint ve Django sürümleri arasındaki farklar

SharePoint (`vue-sharepoint/`) ve Django (`django-vue/`) sürümlerinde arayüzü ve
işleyişi mümkün olduğunca aynı tut. Değişiklik yapmadan önce diğer sürümdeki
karşılığını ve varsa depo kökündeki ilgili notları incele. Platformların
gerektirdiği mimari farklılıkları koru.

Django ve SharePoint uygulama sürümlerini her zaman birlikte güncelle.
Sürüm değişikliğinde depo kökünde `node scripts/version.mjs X.Y.Z` kullan,
`node scripts/version.mjs` ile eşitliği doğrula ve iki dağıtım paketini aynı
kaynak kopyasından hazırla.

Yalnızca iki sürüm arasında kalan farkları kaydet. Her değişiklik için kayıt açma.

- `.arayuz-farklari.md` dosyasına ekran veya bileşen bazında görünüm, metin ve
  etkileşim farklarını yaz.
- `.davranis-farklari.md` dosyasına backend için yalnızca iş mantığı ve davranış
  farklarını yaz. Örneğin aynı işlemde doğrulama, yetkilendirme, numaralandırma
  veya hata yönetimi farklı sonuç veriyorsa bunu kaydet. İşleyişi etkilemeyen
  mimari, API ve veri erişimi farklarını kaydetme.

Her notta ilgili ekranı, bileşeni veya işlemi belirt. İki sürümde neyin farklı
olduğunu ve nedenini bir iki cümleyle açıkla. Fark değişir veya kapanırsa
mevcut notu güncelle. İlgili dosya yoksa ilk kayıtta oluştur. Bu iki kişisel
not dosyasını Git'e ekleme.
