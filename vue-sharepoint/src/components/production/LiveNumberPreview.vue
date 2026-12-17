<script setup lang="ts">
defineProps<{ parts: { text: string; pending: boolean; active: boolean }[] }>()
</script>

<template>
  <section class="preview" aria-label="Numara önizlemesi">
    <span>Numara önizlemesi</span>
    <output aria-live="polite" aria-atomic="true"><span
      v-for="(part, index) in parts" :key="index"
      :class="{ pending: part.pending, active: part.active }"
    >{{ part.text }}</span></output>
    <small v-if="parts.some(part => part.pending)">İşaretli alanlar giriş yaptıkça veya üretim sırasında tamamlanır.</small>
  </section>
</template>

<style scoped>
.preview {
  position: sticky; top: 0; z-index: 2; padding: 18px 16px;
  background: var(--tint); border: 1px solid var(--line); border-radius: 12px;
  text-align: center; color: var(--muted);
}
output {
  display: block; max-height: 25vh; overflow: auto; padding: 6px 0; white-space: pre-wrap;
  font: 650 clamp(22px, 3.6vw, 38px)/1.55 ui-monospace, Consolas, monospace;
  color: var(--app-text-color);
}
.pending { color: var(--muted); }
.active {
  color: var(--accent); text-decoration: underline 3px; text-underline-offset: .2em;
  background: var(--app-surface-bg); border-radius: 4px;
}
.active:empty::before { content: '…'; }
small { font-size: 12px; }
@media (max-height: 540px) { .preview { position: static; } }
</style>
