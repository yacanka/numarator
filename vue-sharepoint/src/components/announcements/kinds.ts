import { AlertCircleOutline, CheckmarkCircleOutline, InformationCircleOutline, WarningOutline } from '@vicons/ionicons5'

export const kinds = {
  info: { label: 'Bilgilendirme', icon: InformationCircleOutline },
  success: { label: 'Başarı', icon: CheckmarkCircleOutline },
  warning: { label: 'Uyarı', icon: WarningOutline },
  error: { label: 'Kritik', icon: AlertCircleOutline },
} as const
