import {
  CalendarRange,
  Wallet,
  FolderOpen,
  LayoutDashboard,
  Users,
  FileCheck2,
  Library,
  Settings2,
  UserCog,
} from 'lucide-react';
import type { workspacePageImports } from '../../workspace-page-imports';

export const navigation = [
  {
    path: '/',
    label: 'Genel Bakış',
    icon: LayoutDashboard,
    description: 'Gününüzü planlayın, çalışma alanınıza hızlıca geçin.',
  },
  {
    path: '/renewals',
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
    path: '/finance',
    label: 'Muhasebe',
    icon: Wallet,
    description: 'Acente alacakları, ödeme vadeleri ve tahsilatlar.',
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
  icon: typeof LayoutDashboard;
  description: string;
  ownerOnly?: boolean;
}>;

export function workspaceSection(pathname: string, fromOverview = false) {
  if (pathname.startsWith('/today-work')) return fromOverview ? '/' : '/renewals';
  if (pathname.startsWith('/tasks/') || pathname === '/ops/readiness' || pathname === '/workload')
    return '/';
  if (pathname.startsWith('/sales-cases/')) return '/customers';
  return navigation.find(
    ({ path }) => pathname === path || (path !== '/' && pathname.startsWith(path + '/')),
  )?.path;
}
