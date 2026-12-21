<script setup lang="ts">
import type { Notice } from '@/stores/maintenance'

defineProps<{ notice: Notice; preview?: boolean }>()
function retry() {
  window.location.reload()
}
</script>

<template>
  <main class="maintenance" :class="{ preview }" aria-labelledby="notice-heading">
    <div class="notice">
      <div class="brand">
        <img src="../assets/numarator.svg" alt="" width="26" height="26" />
        Numaratör
      </div>
      <svg aria-hidden="true" viewBox="0 0 220 154" width="220" height="154">
        <ellipse cx="112" cy="142" rx="77" ry="6" fill="#2779dc" opacity=".12" />
        <g stroke-linejoin="round" stroke-linecap="round">
          <path d="M35 52h8m-4-4v8m125-28h10m-5-5v10M39 107h6m-3-3v6" stroke="#78acfa" stroke-width="3" />
          <rect x="69" y="17" width="86" height="114" rx="10" transform="rotate(9 112 74)" fill="#b1d8ff" />
          <g transform="rotate(-7 102 78)" stroke="#1564c4" stroke-width="3">
            <path d="M69 12h52l26 26v85q0 10-10 10H69q-10 0-10-10V22q0-10 10-10Z" fill="white" />
            <path d="M121 12v17q0 9 9 9h17" fill="#d5eeff" />
            <path d="m91 39-6 35m24-35-6 35M79 50h37M77 63h37" stroke-width="5" />
            <path d="M78 91h49m-49 13h30" stroke="#a1ccfb" stroke-width="5" />
          </g>
          <circle cx="150" cy="107" r="31" fill="#ffce63" stroke="#744508" stroke-width="3" />
          <path d="M143 96v22m14-22v22" stroke="#593606" stroke-width="7" />
        </g>
      </svg>
      <h1 id="notice-heading">{{ notice.title }}</h1>
      <p>{{ notice.description }}</p>
      <div v-if="!preview" class="actions">
        <button type="button" @click="retry">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
            stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M20 10a8 8 0 1 0 0 5m0-11v6h-6" />
          </svg>
          Tekrar dene
        </button>
        <slot />
      </div>
    </div>
  </main>
</template>

<style scoped>
.maintenance {
  display: grid;
  min-height: var(--app-height, 100dvh);
  place-items: center;
  padding: 40px 20px;
  box-sizing: border-box;
  color: var(--app-text-color);
  background: var(--app-body-bg);
}
.preview { min-height: 0; padding: 20px; }
.notice {
  min-width: 0;
  max-width: 580px;
  text-align: center;
  overflow-wrap: anywhere;
}
.brand, .actions, button {
  display: flex;
  justify-content: center;
  align-items: center;
  gap: 9px;
}
.brand { margin-bottom: 30px; font-size: 19px; font-weight: 650; }
.notice > svg { max-width: 100%; height: auto; }
h1 {
  margin: 22px 0 14px;
  font-size: clamp(26px, 4vw, 38px);
  line-height: 1.18;
  letter-spacing: -.025em;
  text-wrap: balance;
}
p {
  white-space: pre-wrap;
  margin: 0;
  font-size: 17px;
  line-height: 1.65;
  color: color-mix(in srgb, currentColor 78%, transparent);
}
.actions { margin-top: 30px; flex-wrap: wrap; gap: 16px; }
button {
  font: inherit;
  font-weight: 600;
  padding: 11px 20px;
  border: 0;
  border-radius: 8px;
  background: #095fc2;
  color: white;
  cursor: pointer;
}
button:hover { background: #05489b; }
button:focus-visible { outline: 3px solid #479bff; outline-offset: 3px; }
</style>
