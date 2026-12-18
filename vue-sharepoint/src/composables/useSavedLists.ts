import { computed, onBeforeUnmount, onMounted, ref, type Ref } from 'vue'
import { useDialog, useMessage } from 'naive-ui'
import { savedListsApi } from '@/api/savedLists'
import type { ListChoice, SavedList } from '@/types'

type ListAction = 'create' | 'overwrite' | 'delete'

export function optionsError(options: ListChoice[]) {
  if (!Array.isArray(options) || !options.length) return 'En az bir seçenek ekleyin.'
  if (options.length > 100) return 'En fazla 100 seçenek ekleyebilirsiniz.'
  if (options.some(item => typeof item?.label !== 'string' || !item.label.trim() || [...item.label].length > 100 ||
      typeof item.code !== 'string' || !/^[A-Z0-9_-]{1,20}$/.test(item.code))) {
    return 'Her satıra ad ve kod girin. Kod için A–Z, 0–9, _ ve - kullanabilirsiniz.'
  }
  if (new Set(options.map(item => item.code)).size !== options.length) return 'Kodlar farklı olmalı.'
  return ''
}

function nameKey(name: string) {
  return name.normalize('NFC').toLowerCase().replace(/\u0307/g, '').trim().replace(/\s+/g, ' ')
}

function copy(options: ListChoice[]) {
  return options.map(({ label, code }) => ({ label, code }))
}

function sameOptions(left: ListChoice[], right: ListChoice[]) {
  return left.length === right.length && left.every(({ label, code }, i) =>
    label === right[i].label && code === right[i].code)
}

// Only ordered choices belong to a personal list. The key and all other fields stay on the segment.
export function useSavedLists(choices: Ref<ListChoice[]>, enabled: boolean) {
  const dialog = useDialog()
  const message = useMessage()
  const initial = copy(choices.value)
  const lists = ref<SavedList[]>([])
  const selectedId = ref<string | null>(null)
  const listName = ref<string | null>('')
  const trimmedName = computed(() => (listName.value ?? '').trim())
  const query = computed(() => nameKey(trimmedName.value))
  const loadingLists = ref(false)
  const listAction = ref<ListAction | null>(null)
  const savingList = computed(() => listAction.value !== null)
  const loadFailed = ref(false)
  let disposed = false

  const selectedList = computed(() => lists.value.find(item =>
    item.id === selectedId.value && nameKey(item.name) === query.value))
  const listOptions = computed(() => lists.value
    .filter(item => selectedList.value || nameKey(item.name).includes(query.value))
    .map(item => ({ label: item.name, value: item.id })))
  const canSave = computed(() => !loadingLists.value && !loadFailed.value && !savingList.value && !optionsError(choices.value))
  const canCreate = computed(() => canSave.value && !!query.value &&
    [...trimmedName.value].length <= 100 && !lists.value.some(item => nameKey(item.name) === query.value))
  const canOverwrite = computed(() => canSave.value && !!selectedList.value &&
    !sameOptions(choices.value, selectedList.value.options))

  async function loadLists() {
    if (loadingLists.value || disposed) return
    loadingLists.value = true
    try {
      const { data } = await savedListsApi.list()
      if (disposed) return
      lists.value = data.data
      loadFailed.value = false
    } catch {
      if (!disposed) loadFailed.value = true
    } finally {
      loadingLists.value = false
    }
  }

  function selectList(id: string | null) {
    if (savingList.value || selectedList.value?.id === id) return
    if (!id) {
      listName.value = ''
      selectedId.value = null
      return
    }
    const item = lists.value.find(list => list.id === id)
    if (!item) return
    const apply = () => {
      selectedId.value = item.id
      listName.value = item.name
      choices.value = copy(item.options)
    }
    if (sameOptions(choices.value, selectedList.value?.options ?? initial) ||
        sameOptions(choices.value, item.options)) return apply()
    // AutoComplete emits the option label immediately after select. Restore
    // the previous text if the user closes the dialog without loading it.
    const previousName = listName.value
    dialog.warning({
      onAfterLeave: () => {
        if (selectedList.value?.id !== id) listName.value = previousName
      },
      title: 'Seçenekler değiştirilsin mi?',
      content: 'Düzenlediğiniz seçenekler kayıtlı listedeki seçeneklerle değiştirilecek.',
      style: { width: 'min(460px, calc(100vw - 24px))' },
      negativeText: 'Düzenlemeye devam et', positiveText: 'Listeyi yükle', onPositiveClick: apply,
    })
  }

  async function write(kind: ListAction, action: () => Promise<unknown>) {
    if (savingList.value || disposed) return
    listAction.value = kind
    try {
      await action()
    } catch (error: any) {
      if (disposed) return
      message.error(error.response?.data?.error?.message || 'Liste işlemi tamamlanamadı.')
      // Keep the draft, but do not allow a stale edit to overwrite a newly fetched revision.
      if ([404, 409].includes(error.response?.status)) {
        selectedId.value = null
        await loadLists()
      }
    } finally {
      listAction.value = null
    }
  }

  function saved(item: SavedList) {
    if (disposed) return
    lists.value = [...lists.value.filter(list => list.id !== item.id), item]
      .sort((a, b) => a.name.localeCompare(b.name, 'tr'))
    selectedId.value = item.id
    listName.value = item.name
    message.success('Liste kaydedildi.')
  }

  function createList() {
    if (!canCreate.value) return
    return write('create', async () => {
      const { data } = await savedListsApi.create({ name: trimmedName.value, options: copy(choices.value) })
      saved(data.data)
    })
  }

  function overwriteList() {
    const item = selectedList.value
    if (!item || !canOverwrite.value) return
    return write('overwrite', async () => {
      const { data } = await savedListsApi.update(item.id, {
        name: item.name, revision: item.revision, options: copy(choices.value),
      })
      saved(data.data)
    })
  }

  function deleteList() {
    const item = selectedList.value
    if (!item) return
    return write('delete', async () => {
      await savedListsApi.remove(item.id, item.revision)
      if (disposed) return
      selectedId.value = null
      listName.value = ''
      lists.value = lists.value.filter(list => list.id !== item.id)
      message.success('Liste silindi. Segmentteki seçenekler korundu.')
    })
  }

  if (enabled) onMounted(loadLists)
  onBeforeUnmount(() => { disposed = true })

  return {
    listOptions, selectedList, listName, loadingLists, loadFailed, listAction, savingList, canCreate, canOverwrite,
    loadLists, selectList, createList, overwriteList, deleteList,
  }
}
