"""Permission codes and the prerequisites shared by the API and role editor."""

GRANTS = {
    'dashboard.view': 'Paneli görüntüle',
    'documents.view': 'Belgeleri görüntüle',
    'numbers.generate': 'Numara üret',
    'numbers.status': 'Durum değiştir',
    'numbers.cancel': 'Numara iptal et',
    'documents.export': 'Excel indir',
    'files.view': 'Ekleri listele',
    'files.download': 'Ekleri indir',
    'files.upload': 'Ek yükle',
    'formats.view': 'Formatları görüntüle',
    'formats.create': 'Format oluştur ve kopyala',
    'formats.edit': 'Format düzenle',
    'formats.delete': 'Format sil',
    'formats.activate': 'Format durumunu değiştir',
    'categories.view': 'Kategorileri ve belge durumlarını görüntüle',
    'categories.manage': 'Kategorileri ve belge durumlarını yönet',
}
REQUIRES = {
    'numbers.generate': ['formats.view'],
    'numbers.status': ['documents.view'],
    'numbers.cancel': ['documents.view'],
    'documents.export': ['documents.view'],
    'files.view': ['documents.view'],
    'files.download': ['documents.view', 'files.view'],
    'files.upload': ['documents.view', 'files.view'],
    'formats.create': ['formats.view', 'categories.view'],
    'formats.edit': ['formats.view', 'categories.view'],
    'formats.delete': ['formats.view'],
    'formats.activate': ['formats.view'],
    'categories.manage': ['categories.view'],
}
