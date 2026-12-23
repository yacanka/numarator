import { readFileSync } from 'node:fs'

// Both apps must build independently, including the offline Django package.
// Keep platform integrations out of this list. Compare shared UI without EOL noise.
const shared = [
  'components/document/DocumentAttachments.vue',
  'components/document/DocumentNotes.vue',
  'components/document/DocumentName.vue',
  'components/document/DocumentRevisions.vue',
  'components/document/RevisionBadge.vue',
  'components/document/revision.ts',
  'components/document/GenerateModal.vue',
  'components/document/HistoricalImport.vue',
  'types/history.ts',
  'components/format/categoryIcons.ts',
  'components/format/CategoryIconPicker.vue',
  'components/format/FormatOrderEditor.vue',
  'components/format/SegmentEditor.vue',
  'components/format/SegmentPalette.vue',
  'components/production/LiveNumberPreview.vue',
  'components/production/ProductionFormatCard.vue',
  'components/production/ProductionInput.vue',
  'components/production/ProductionResult.vue',
  'components/production/ProductionWizard.vue',
  'composables/useDocumentStatuses.ts',
  'composables/useFormatGuard.ts',
  'composables/useFormatPages.ts',
  'composables/useNarrowScreen.ts',
  'composables/useProductionWizard.ts',
  'composables/productionFields.ts',
  'engine/segmentRules.ts',
  'composables/useSavedLists.ts',
  'router/management.ts',
  'styles/overlays.css',
  'views/CategoriesView.vue',
  'components/layout/FeedbackAlerts.vue',
  'types/feedback.ts',
  'views/FeedbackView.vue',
  'views/DashboardView.vue',
  'views/ManagementView.vue',
  'views/SettingsView.vue',
]

function read(root, file) {
  return readFileSync(new URL('../' + root + '/src/' + file, import.meta.url), 'utf8').replaceAll('\r\n', '\n')
}

const differences = shared.filter(file => read('vue-sharepoint', file) !== read('django-vue/frontend', file))
if (differences.length) {
  console.error('Ortak arayüz dosyaları farklı:\n' + differences.join('\n'))
  process.exitCode = 1
}
