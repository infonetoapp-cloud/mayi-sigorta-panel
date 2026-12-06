import {
  CalendarRange,
  FolderOpen,
  Users,
  FileCheck2,
  Library,
  Settings2,
  UserCog,
  type LucideIcon,
} from 'lucide-react';
import type { workspacePageImports } from '../../workspace-page-imports';

export const RENEWALS_HOME = '/renewals';
export const AGENCY_OPERATIONS_PATH = '/agency-settings/operations';

export const navigation = [
  {
    path: RENEWALS_HOME,
    label: 'Yenilemeler',
    icon: CalendarRange,
    description: 'Açık ve tamamlanan müşteri yenilemeleri.',
  },
  {
    path: '/customers',
    label: 'Müşteriler',
    icon: Users,
    description: 'Acente müşterileri ve ortak müşteri geçmişi.',
  },
  {
    path: '/policies',
    label: 'Poliçeler',
    icon: FileCheck2,
    description: 'Poliçe kayıtları ve dönem bilgileri.',
  },
  {
    path: '/claims',
    label: 'Hasar Dosyaları',
    icon: FolderOpen,
    description: 'Hasar dosyaları, durum ve not geçmişi.',
  },
  {
    path: '/catalogs',
    label: 'Kataloglar',
    icon: Library,
    description: 'Sigorta şirketleri, ürünler ve seçenekler.',
  },
  // Settings reads are available to active members in the existing contract;
  // mutation authority stays with the existing server permission checks.
  {
    path: '/agency-settings',
    label: 'Acente Ayarları',
    icon: Settings2,
    description: 'Acente çalışma ve yenileme ayarları.',
  },
  {
    path: '/personnel',
    label: 'Personel ve İzinler',
    icon: UserCog,
    description: 'Personel hesapları ve erişim izinleri.',
    ownerOnly: true,
  },
] satisfies Array<{
  path: keyof typeof workspacePageImports;
  label: string;
  icon: LucideIcon;
  description: string;
  ownerOnly?: boolean;
}>;

export function workspaceSection(pathname: string) {
  if (pathname.startsWith('/today-work') || pathname.startsWith('/tasks/')) return RENEWALS_HOME;
  if (pathname === '/ops/readiness') return '/agency-settings';
  if (pathname.startsWith('/sales-cases/')) return '/customers';
  return navigation.find(({ path }) => pathname === path || pathname.startsWith(path + '/'))?.path;
}
