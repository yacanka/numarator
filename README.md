# Numarator

| Klasör | İçerik |
| --- | --- |
| [django-vue/](django-vue/README.md) | Mevcut Django REST ve Vue uygulaması, Windows Manager, kurulum betikleri ve belgeler |
| [vue-sharepoint/](vue-sharepoint/README.md) | Bağımsız Vue uygulaması, SharePoint Server 2019 liste kurulumu, tarayıcı istemcisi ve dağıtım paketi |
| [releases/](releases/) | [Vue + SharePoint 2019 kurulum ZIP’i 1.2.2 (13 liste)](releases/Numarator_SP2019_v1.2.2.zip), Windows paketi ve SHA-256 özetleri |

Kişisel seçim listeleri ve belge durumu yönetimi için [Django geçiş adımlarını](django-vue/README.md#kategoriler-ve-durumlar)
veya [SharePoint 1.3.0 kurulum rehberini](vue-sharepoint/deployment/KURULUM.md) izleyin.
SharePoint 1.3.0 paketini oluşturmak için `vue-sharepoint` klasöründe `npm ci` ve
`npm run build` çalıştırın. ZIP ve SHA-256 özeti `vue-sharepoint/package/` altına yazılır.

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
