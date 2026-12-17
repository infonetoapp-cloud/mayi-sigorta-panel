import {
  CalendarRange,
  Wallet,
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
    requires: 'customer.read',
    description: 'Acente müşterileri ve ortak müşteri geçmişi.',
  },
  {
    path: '/policies',
    label: 'Poliçeler',
    icon: FileCheck2,
    requires: 'policy.read',
    description: 'Poliçe kayıtları ve dönem bilgileri.',
  },
  {
    path: '/finance',
    label: 'Tahsilatlar',
    icon: Wallet,
    requires: 'finance.read',
    description: 'Açık borçlar, vadeler ve ödemeler.',
  },
  {
    path: '/claims',
    label: 'Hasar Dosyaları',
    icon: FolderOpen,
    requires: 'claim.read',
    description: 'Hasar dosyaları, durum ve not geçmişi.',
  },
  {
    path: '/catalogs',
    label: 'Kataloglar',
    icon: Library,
    requires: 'catalog.manage',
    description: 'Sigorta şirketleri, ürünler ve seçenekler.',
  },
  // Catalog and settings reads stay open to members for forms; the menu shows the pages
  // only to people who can change them, so nobody lands on buttons that answer "forbidden".
  {
    path: '/agency-settings',
    label: 'Acente Ayarları',
    icon: Settings2,
    requires: 'agency.settings.manage',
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
  requires?: string;
}>;

/** Menu items this person can open: owners see all, members see what their permissions allow. */
export function visibleNavigation(owner: boolean, permissions: readonly string[] = []) {
  return navigation.filter((item) => {
    if (owner) return true;
    const rules: { ownerOnly?: boolean; requires?: string } = item;
    return !rules.ownerOnly && (!rules.requires || permissions.includes(rules.requires));
  });
}

export function workspaceSection(pathname: string) {
  if (pathname.startsWith('/today-work') || pathname.startsWith('/tasks/')) return RENEWALS_HOME;
  if (pathname === '/ops/readiness') return '/agency-settings';
  if (pathname.startsWith('/sales-cases/')) return '/customers';
  return navigation.find(({ path }) => pathname === path || pathname.startsWith(path + '/'))?.path;
}
