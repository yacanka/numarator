# Numarator Manager

Windows x64 dağıtım ZIP’inin tamamını yerel bir klasöre çıkarıp
`NumaratorManager.exe` dosyasını açın. `_internal`, `backend`, `frontend`
ve `scripts` klasörleri EXE ile aynı dizinde kalmalı. Git kopyasında Tk içeren
bir Python kurulumuyla `NumaratorManager.pyw` giriş noktasını da açabilirsiniz.

**Local** profili Django ve Vite’ı `127.0.0.1` üzerinde başlatır. Varsayılan
backend ve frontend portları sırasıyla `8000` ve `5173`. AW Center bu portları
kullanıyorsa Numarator için `8100` ve `5174` seçin. Local varsayılan Django
ayarlarını ve varsa `backend/.env` dosyasını kullanır. Başka bir dosya seçerseniz
o profilin Django süreci dosyayı okur. Dosyayı Manager üzerinden değiştiremezsiniz.

**Prod** mevcut native SQLite + HTTPS profilidir. Makineye ait IPv4 adresini,
portu ve proje dışındaki PEM dosyalarını seçin. İlk kurulumda varsayılan
`%LOCALAPPDATA%\Numarator\production.env` ve veri dizini gerekirse oluşturulur.
Mevcut hızlı başlangıç portları ve TLS yolları ilk açılışta önerilir. Son profil
ve Manager ayarları proje kopyası başına `manager.json` dosyasında saklanır.
Mevcut verilerle farklı bir klasörde açarken aynı Prod env ve TLS dosyalarını seçin.

## İlk açılış ve güncellemeler

1. **Paketler** sekmesinden seçili profil için paketleri denetleyin ve gerekirse kurun.
   Manager kurulu CPython 3.11+ ile Node.js 20+/npm’i kullanır. Hazır
   `backend/.venv` varsayılandır. Başka bir kurulu Python seçmek ayrı bir sanal
   ortam kullanır. Hazır Prod’u başlatmak için Node.js gerekmez.
2. Prod’da mevcut sertifika ve anahtarı seçebilir veya **TLS oluştur / yenile**
   ile kendinden imzalı bir çift oluşturabilirsiniz. Mevcut dosyalar ancak
   açık onay ve yedek doğrulaması sonrasında yenilenir. Tarayıcıların yeni
   sertifikaya güvenmesini ayrıca sağlayın.
3. **Çalıştır** ile açın. Yeni veritabanı için ilk yönetici bilgileri istenir.
   İki hazırlık kontrolü tamamlanınca tarayıcı açılır. **Durdur**, Manager’ın
   açtığı süreçleri kapatır.
4. Güncellemede **Frontend’i derle** (Prod) ve gerektiğinde **Bekleyen
   migration’ları uygula** seçeneklerini kullanın. Mevcut SQLite veritabanında
   migration için onay istenir ve yedek doğrulanır. Yedekler
   `%LOCALAPPDATA%\Numarator\backups` altında tutulur. Güncellemeden sonra günlük
   açılış için bu seçenekleri kapatın. Manager, `launcher.py` ve Windows hızlı
   başlangıç kısayolları aynı proje kopyasının kilidini paylaşır. Ayrı terminal
   açan eski `start-dev.bat` akışını Manager ile aynı kopyada birlikte çalıştırmayın.

## Paketler ve arşivler

- **Online** genel PyPI ve npm kaynaklarını kullanır. **Kurumsal** için tam HTTPS
  PyPI indeks ve npm registry adreslerini girin. Adreslere kullanıcı adı, parola
  veya token eklemeyin.
- **Online** ve **Kurumsal** kaynaklarında **Paketleri kur** doğrudan
  `pip install` ve `npm ci` çalıştırır. Kurulum için Manager önbelleği gerekmez.
  Paket yöneticileri kendi önbelleklerini kullanabilir.
- Yalnızca çevrimdışı kurulum paketi hazırlayacaksanız **Çevrimdışı ZIP hazırlığı**
  bölümündeki **Eksik paketleri indir** ile profil önbelleğini oluşturun.
  Kurulu paketler değişmez. Manager, kilit dosyasındaki SHA-512 değerleriyle
  eşleşen yerel npm paketlerini ve önceki önbellekte doğrulanabilen Python
  wheel dosyalarını kullanır.
  Eksikler için seçili paket kaynağına erişim gerekir. npm kurulumu başarılı
  olsa bile bazı proxy ayarlarında paket arşivleri diske yazılmayabilir.
  Manager bu durumda yalnızca eksik arşivleri kilitli sürümleriyle
  `npm pack --ignore-scripts` üzerinden ister. SHA-512 kontrolünden sonra
  temiz bir klasörde çevrimdışı kurulumu sınar. Bu indirme adımı ZIP
  oluşturulurken çalışmaz.
- Önbellek her proje kopyası için
  `%LOCALAPPDATA%\Numarator\launcher\<proje kimliği>\packages\` altında
  `development` ve `production` klasörlerinde ayrı tutulur. **Klasörü aç**
  seçili profilin konumunu gösterir. Bu klasöre kişisel dosya koymayın.
  Paneldeki sayılar yalnızca ZIP için saklanan paketleri ve diskte kapladıkları
  alanı gösterir. Kurulumu kontrol etmek için **Paketleri denetle** düğmesini kullanın.
  **Önbelleği doğrula** dosya özetlerini, Python bağımlılıklarını ve temiz bir
  klasörde `npm ci --offline` kurulumunu denetler. **Önbelleği temizle**
  onaydan sonra yalnızca seçili profilin önbelleğini kaldırır. Kurulu paketler,
  diğer profil ve genel npm önbelleği korunur.
- **Offline** için `manifest.json`, `wheels` ve `npm-cache` içeren `offline`
  dizinini seçin. Paket seçili profile, platforma, Python minor sürümüne ve
  bağımlılık kilitlerine uygun olmalı.
- Git kopyasında **Proje ZIP’i oluştur** izlenen kaynakların diskteki hâlini
  alır. Bağımlılıkları eklerseniz **Online** ve **Kurumsal** kaynaklarında
  kalıcı önbelleği internetsiz doğrular. Paket indirmez. Önbellek eksikse,
  kilit dosyaları, paket kaynağı veya Python alt sürümü değiştiyse önce
  **Eksik paketleri indir** düğmesini kullanın. Seçilen Python kurulumunda
  pip, bilgisayarda Node.js ve npm bulunmalıdır. **Offline** kaynağında
  doğrudan seçtiğiniz klasörü doğrular ve paketler.
  Hedefte arşivi çıkarıp Manager’ın bulunduğu kaynak kopyasında **Offline** kurulumu
  kullanabilir veya paketin türüne göre `python launcher.py setup --mode offline
  --environment development` ya da `--environment production` çalıştırabilirsiniz.
- **Git değişikliklerini paketle** son commit’lerin içeriklerini ve silinen yolları
  ayrı bir ZIP’e yazar. Hedefte başlangıç commit’ini doğrulayıp ZIP içindeki
  `UYGULAMA.txt` dosyasını izleyin.

Manager ve `python launcher.py package-offline` için kullanılmayan bir
`.zip` adı seçin. Arşiv aynı dizinde geçici olarak hazırlanır ve yazma
tamamlanınca hedef adıyla yayımlanır. Mevcut dosyaların üzerine yazılmaz.
Önceki arşivi koruyarak yeni bir paket oluşturmak için örneğin
`python launcher.py package-offline --output numarator-offline-2.zip` çalıştırın.

## Windows dağıtımını oluşturma

Windows x64 üzerinde Tk içeren CPython 3.11 ile proje kökünde:

```powershell
python -m venv .manager-build/venv
.\.manager-build\venv\Scripts\python.exe -m pip install -r packaging/manager-requirements.txt
.\.manager-build\venv\Scripts\python.exe scripts/build_manager.py
```

`output` altında Windows ZIP’i ve SHA-256 dosyası oluşur. ZIP içindeki
`manager-manifest.json` dosya bazında bütünlük bilgilerini taşır. Komut satırı
başlatıcıları için [Windows hızlı başlangıç rehberine](windows-quickstart.md) bakın.
