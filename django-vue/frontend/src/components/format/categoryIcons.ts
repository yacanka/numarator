import {
  ArchiveOutline, BriefcaseOutline, BusinessOutline, CalendarOutline, CardOutline, CartOutline,
  CashOutline, ClipboardOutline, ConstructOutline, DocumentTextOutline, FolderOutline, HammerOutline,
  HeartOutline, LibraryOutline, MailOutline, PeopleOutline, RibbonOutline, SchoolOutline,
  SettingsOutline, ShieldCheckmarkOutline, StatsChartOutline, StorefrontOutline, TimeOutline, WalletOutline,
} from '@vicons/ionicons5'

// Store stable keys, never resolve an arbitrary server value as a component.
export const categoryIcons = [
  { key: 'ion:document', label: 'Belge', icon: DocumentTextOutline },
  { key: 'ion:folder', label: 'Klasör', icon: FolderOutline },
  { key: 'ion:archive', label: 'Arşiv', icon: ArchiveOutline },
  { key: 'ion:mail', label: 'Yazışma', icon: MailOutline },
  { key: 'ion:business', label: 'Firma', icon: BusinessOutline },
  { key: 'ion:people', label: 'Personel', icon: PeopleOutline },
  { key: 'ion:cash', label: 'Finans', icon: CashOutline },
  { key: 'ion:wallet', label: 'Bütçe', icon: WalletOutline },
  { key: 'ion:card', label: 'Ödeme', icon: CardOutline },
  { key: 'ion:cart', label: 'Satın alma', icon: CartOutline },
  { key: 'ion:store', label: 'Satış', icon: StorefrontOutline },
  { key: 'ion:chart', label: 'Rapor', icon: StatsChartOutline },
  { key: 'ion:briefcase', label: 'İş', icon: BriefcaseOutline },
  { key: 'ion:clipboard', label: 'Görev', icon: ClipboardOutline },
  { key: 'ion:calendar', label: 'Takvim', icon: CalendarOutline },
  { key: 'ion:time', label: 'Süre', icon: TimeOutline },
  { key: 'ion:library', label: 'Kütüphane', icon: LibraryOutline },
  { key: 'ion:school', label: 'Eğitim', icon: SchoolOutline },
  { key: 'ion:ribbon', label: 'Kalite', icon: RibbonOutline },
  { key: 'ion:shield', label: 'Güvenlik', icon: ShieldCheckmarkOutline },
  { key: 'ion:tools', label: 'Bakım', icon: ConstructOutline },
  { key: 'ion:settings', label: 'Teknik', icon: SettingsOutline },
  { key: 'ion:hammer', label: 'Hukuk', icon: HammerOutline },
  { key: 'ion:heart', label: 'Sağlık', icon: HeartOutline },
]

export function categoryIcon(key: string) {
  return categoryIcons.find(item => item.key === key)
}
