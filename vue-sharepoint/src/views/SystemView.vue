<script setup lang="ts">
import { computed, onMounted, ref, shallowRef } from 'vue'
import { useRouter } from 'vue-router'
import { NAlert, NButton, NCard, NInput, NTag, NText } from 'naive-ui'
import { bootstrap, checkIntegrity, database, isDemo, session } from '@/runtime'
import { acceptance, hasBootstrap, type AcceptanceReport } from '@/domain/acceptance'
import { gate, pending, recover } from '@/domain/publication'
import { directory, schema } from '@/domain/schema'
import { SharePointClient } from '@/sharepoint/client'
import { audit, provision, type Check } from '@/sharepoint/provision'
import { SpError, type Row } from '@/sharepoint/store'

const router = useRouter()
const demo = isDemo()
const owner = ref(false)
const ready = ref(false)
const initialized = ref(false)
const busy = ref('')
const error = ref('')
const notice = ref('')
const setupCode = ref('')
const testCode = ref('')
const recoveryCode = ref('')
const checks = ref<Check[]>([])
const report = ref<AcceptanceReport>()
const snapshot = shallowRef<Row>()
const intent = computed(() => snapshot.value && pending(snapshot.value))
const canRecover = ref(false)
const missing = computed(() => checks.value.filter(check => check.missing).length)
const failed = computed(() => checks.value.filter(check => !check.ok && !check.missing).length)
const incomplete = computed(() => missing.value > 0 || failed.value > 0)
const phases = { planning: 'Planlama', staging: 'Kayıtları hazırlama', published: 'Yayımlama sonrası tamamlama' }

function live() {
  const db = database()
  if (demo || !(db instanceof SharePointClient)) throw new SpError('Sunucu bağlantısı gerekli.')
  return db
}

async function run(label: string, action: () => Promise<void>) {
  if (busy.value) return
  busy.value = label
  error.value = ''
  notice.value = ''
  try {
    await action()
  } catch (reason) {
    error.value = reason instanceof SpError ? reason.message : 'İşlem tamamlanamadı. Bağlantıyı ve kurulumu denetleyin.'
  } finally {
    busy.value = ''
  }
}

async function refreshGate() {
  snapshot.value = undefined
  canRecover.value = false
  recoveryCode.value = ''
  const row = await gate(database())
  const current = pending(row)
  if (current) {
    const { user } = await session()
    canRecover.value = user.is_staff === true
  }
  snapshot.value = row
}

async function health() {
  owner.value = ready.value = initialized.value = false
  snapshot.value = undefined
  checks.value = []
  if (!demo) {
    const db = live()
    db.clearSchema()
    owner.value = (await db.currentUser()).isOwner
    if (owner.value) {
      checks.value = await audit(db, schema, directory)
      // The optional navigation list must not prevent recovery during a 1.3 upgrade.
      if (checks.value.some(check => !check.ok && check.name !== 'Numaratör')) return
    } else if (!(await session()).user.is_staff) {
      throw new SpError('Yönetici yetkisi gerekli.', 403)
    }
    ready.value = true
    initialized.value = await hasBootstrap(db)
    if (!initialized.value) return
  }
  await refreshGate()
}

function inspect() {
  return run('Denetleniyor', health)
}

function install() {
  return run('Kurulum sürüyor', async () => {
    const db = live()
    if (intent.value) throw new SpError('Önce bekleyen işlemi tamamlayın.', 409)
    const confirmation = setupCode.value
    setupCode.value = ''
    ready.value = initialized.value = false
    checks.value = await provision(db, schema, confirmation, directory)
    if (incomplete.value) return
    ready.value = true
    await bootstrap(db)
    initialized.value = await hasBootstrap(db)
    if (!initialized.value) throw new SpError('Başlangıç kayıtları doğrulanamadı. Kurulumu yeniden denetleyin.')
    await refreshGate()
    notice.value = 'Kurulum ve başlangıç kayıtları doğrulandı.'
  })
}

function inspectRelations() {
  return run('İlişkiler denetleniyor', async () => {
    if (!demo && !(await live().currentUser()).isOwner) throw new SpError('Site sahibi gerekli.', 403)
    const {checked} = await checkIntegrity(database())
    notice.value = checked+' kayıt ve rol bağlantıları doğrulandı.'
  })
}

function testInstallation() {
  return run('Kabul sınaması sürüyor', async () => {
    const confirmation = testCode.value
    testCode.value = ''
    report.value = undefined
    report.value = await acceptance(live(), confirmation)
  })
}

function saveReport() {
  if (!report.value) return
  const blob = new Blob([JSON.stringify(report.value, null, 2)], { type: 'application/json' })
  const link = document.createElement('a')
  link.href = URL.createObjectURL(blob)
  link.download = 'numarator-kabul-' + report.value.key.slice(6) + '.json'
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 1000)
}

function resume() {
  return run('İşlem kurtarılıyor', async () => {
    const expected = snapshot.value
    if (!expected || !canRecover.value || recoveryCode.value !== 'KURTAR')
      throw new SpError('Kurtarma işlemi için yetki ve onay gerekli.')
    recoveryCode.value = ''
    const cancelled = intent.value?.phase === 'planning'
    await recover(await session(), expected)
    await refreshGate()
    notice.value = cancelled ? 'Planlama kilidi kaldırıldı.' : 'Bekleyen işlem tamamlandı.'
  })
}

function home() {
  if (demo) return router.push('/')
  const destination = new URL(router.resolve('/').href, window.location.href)
  window.location.replace(destination.href)
  if (destination.pathname === window.location.pathname) window.location.reload()
}

onMounted(inspect)
</script>

<template>
  <main class="system-view" :aria-busy="!!busy">
    <header>
      <div>
        <n-text depth="3">{{ demo ? 'Numaratör · Deneme' : 'Numaratör' }}</n-text>
        <h1>Sistem durumu</h1>
      </div>
      <n-button :disabled="!!busy" @click="home">Uygulamaya dön</n-button>
    </header>

    <div class="status" aria-live="polite">
      <n-alert v-if="error" type="error">{{ error }}</n-alert>
      <n-alert v-else-if="notice" type="success">{{ notice }}</n-alert>
      <n-alert v-else-if="busy" type="info">{{ busy }}…</n-alert>
    </div>

    <n-card :title="demo ? 'Deneme ortamı' : 'Kurulum denetimi'" :bordered="false">
      <p v-if="demo">Veriler bu oturumda bellekte tutulur. Sunucuya istek gönderilmez.</p>
      <p v-else>Denetim yalnızca oturumu, liste ayarlarını, izinleri ve başlangıç kayıtlarını okur.</p>
      <div class="actions">
        <n-button :disabled="!!busy" @click="inspect">Yeniden denetle</n-button>
        <n-tag v-if="missing" type="warning">{{ missing }} kurulum öğesi eksik</n-tag>
        <n-tag v-if="failed" type="error">{{ failed }} denetim başarısız</n-tag>
        <n-tag v-else-if="!missing && (initialized || (demo && snapshot))" type="success">Hazır</n-tag>
        <n-tag v-else-if="ready && !initialized && !busy" type="warning">Başlangıç kayıtları eksik</n-tag>
      </div>
      <p v-if="!demo && !owner && !busy && !error">Kurulum ve izin denetimi için site yöneticisi gerekli.</p>
      <details v-if="checks.length" :open="incomplete" class="results">
        <summary>Denetim sonuçları ({{ checks.length }})</summary>
        <ul>
          <li v-for="check in checks" :key="check.name">
            <n-text v-if="check.missing" type="warning">Eksik</n-text>
            <n-text v-else :type="check.ok ? 'success' : 'error'">{{ check.ok ? 'Geçti' : 'Uyarı' }}</n-text>
            <strong>{{ check.name }}</strong>
            <span>{{ check.message }}</span>
          </li>
        </ul>
      </details>
    </n-card>

    <n-card v-if="!demo && owner && (!initialized || incomplete)" title="Numaratör kurulumu" :bordered="false">
      <p>Eksik NUM_Test_ listeleri, sütunları, dizinleri ve grupları oluşturulur.
        Numaratör bağlantı listesi doğrulanınca teknik listeler Site İçeriği’nden gizlenir. Bağlantı listesine site sahipleri tam denetim, Numaratör yöneticileri okuma izniyle erişir.</p>
      <p>KUR işleminden sonra profil listesine erişimi olan kullanıcılar tüm profillerdeki ad, soyad
        ve e-posta bilgilerini okuyabilir. Normal kullanıcılar yalnızca kendi profilini düzenleyebilir.</p>
      <p>Eski kurulumda önce yedek alın, yazmaları durdurun ve bekleyen işlemleri tamamlayın.
        KUR eksik sütunları ve ilişkileri mevcut kayıtlara ekler. Kesintide aynı hesapla devam edin.</p>
      <label for="num-setup">Onaylamak için <strong>KUR</strong> yazın.</label>
      <div class="actions">
        <n-input v-model:value="setupCode" :input-props="{ id: 'num-setup' }" :disabled="!!busy" />
        <n-button type="primary" :disabled="!!busy || !!intent || setupCode !== 'KUR'" @click="install">
          {{ ready && !incomplete ? 'Başlangıç kayıtlarını tamamla' : 'Kurulumu başlat' }}
        </n-button>
      </div>
    </n-card>

    <n-card v-if="snapshot" title="İşlem kurtarma" :bordered="false">
      <template v-if="intent">
        <n-alert type="warning" :title="phases[intent.phase]">
          İşlem {{ new Date(intent.started).toLocaleString('tr-TR') }} tarihinde başladı.
          Önce işlemin başka bir sekmede sürmediğinden emin olun.
        </n-alert>
        <template v-if="canRecover">
          <p v-if="intent.phase === 'planning'">Henüz kayda alınmamış planı iptal ederek kilidi kaldırabilirsiniz.</p>
          <p v-else>Kaydedilen plan doğrulanır ve eksik adımlar tamamlanır.</p>
          <label for="num-recovery">Onaylamak için <strong>KURTAR</strong> yazın.</label>
          <div class="actions">
            <n-input v-model:value="recoveryCode" :input-props="{ id: 'num-recovery' }" :disabled="!!busy" />
            <n-button type="warning" :disabled="!!busy || recoveryCode !== 'KURTAR'" @click="resume">
              {{ intent.phase === 'planning' ? 'Planlamayı iptal et' : 'İşlemi tamamla' }}
            </n-button>
          </div>
        </template>
        <p v-else>Kurtarma için yönetici yetkisi gerekli.</p>
      </template>
      <p v-else>Bekleyen işlem yok.</p>
    </n-card>

    <n-card v-if="demo || (owner && initialized)" title="Veri bütünlüğü" :bordered="false">
      <p>Lookup, kalıcı kimlik, belge alanları, rol bağlantıları ve toplamlar kontrol edilir.
        Tam tarama büyük listelerde zaman alabilir. Bu denetim veri değiştirmez.</p>
      <n-button :disabled="!!busy || !!intent" @click="inspectRelations">İlişkileri denetle</n-button>
    </n-card>
    <n-card v-if="!demo && owner && initialized" title="Kabul sınaması" :bordered="false">
      <p>Settings ve Attachments listelerine kalıcı deneme kayıtları ve küçük bir metin dosyası eklenir.
        ETag çakışması, benzersiz anahtar ve dosya içeriği doğrulanır. Belge numarası üretilmez.</p>
      <label for="num-test">Onaylamak için <strong>TEST</strong> yazın.</label>
      <div class="actions">
        <n-input v-model:value="testCode" :input-props="{ id: 'num-test' }" :disabled="!!busy" />
        <n-button type="primary" :disabled="!!busy || testCode !== 'TEST'" @click="testInstallation">
          Sınamayı başlat
        </n-button>
      </div>
      <div v-if="report" class="results" aria-live="polite">
        <n-alert :type="report.ok ? 'success' : 'error'">
          {{ report.ok ? 'Sınama tamamlandı.' : 'Sınama durdu.' }} {{ report.key }}
        </n-alert>
        <ul>
          <li v-for="check in report.checks" :key="check.name">
            <strong>{{ check.name }}</strong><span>{{ check.message }}</span>
          </li>
        </ul>
        <n-button @click="saveReport">JSON raporunu indir</n-button>
      </div>
    </n-card>
  </main>
</template>

<style scoped>
.system-view {
  max-width: 900px;
  margin: 0 auto;
  padding: clamp(16px, 4vw, 44px);
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 18px;
  overflow-wrap: anywhere;
}
header, .actions, li {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px 16px;
}
header { justify-content: space-between; }
h1 { font-size: 26px; font-weight: 600; line-height: 1.35; margin: 4px 0 0; }
p { margin: 0 0 12px; }
p:last-child { margin-bottom: 0; }
label { display: block; margin-bottom: 6px; }
.actions .n-input { max-width: 160px; }
.results { margin-top: 16px; }
summary { cursor: pointer; font-weight: 600; }
ul { list-style: none; padding: 0; margin: 8px 0; }
li { padding: 8px 0; border-bottom: 1px solid #8883; }
li strong { flex: 1 1 205px; }
li > span:last-child { flex: 2 1 270px; }
.status:empty { display: none; }
</style>
