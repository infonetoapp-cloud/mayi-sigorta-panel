import { Button } from './ui/button';
import { useEffect, useId, useLayoutEffect, useState, useRef } from 'react';
import { ChevronDown, CircleAlert, Copy, Eye, EyeOff, UserRound } from 'lucide-react';
import { RecordStatus } from './ui/record-status';
import { ReturnToRecords } from './layout/OperationalNavigation';
import { PageHeader } from './layout/PageContainer';
import { scrollWorkspace, workspaceScrollTop } from './layout/workspace-scroll';
import {
  PERMISSION_CATALOG,
  createOnboardingTemplateGrants,
  createFullPersonnelGrants,
  FULL_PERSONNEL_TEMPLATE,
  isOwnerOnlyPermission,
  isRetiredPermission,
} from '../../shared/permissions';
import { invalidateCsrfToken } from '../App';
import { authErrorMessage } from '../auth-errors';
interface Grant {
  permission_code: string;
  scope: 'UNSCOPED' | 'ASSIGNED' | 'AGENCY';
}
interface Person {
  id: string;
  user_id: string;
  display_name: string | null;
  login_email: string | null;
  type: 'OWNER' | 'MEMBER';
  status: string;
  version: number;
  grants: Grant[];
}
const personnelStatus: Record<string, string> = {
  ACTIVE: 'Aktif',
  INVITED: 'Davet edildi',
  SUSPENDED: 'Askıda',
  INACTIVE: 'Pasif',
};
const actions = {
  permissions: [
    'İzinleri düzenle',
    'Kaydettiğinizde bu hesabın açık oturumları kapanır. Yeni izinler bir sonraki girişte geçerli olur.',
  ],
  reset: ['Şifre sıfırla', 'Çalışan, geçici şifreyle giriş yapıp yeni bir şifre belirler.'],
  suspend: [
    'Askıya al',
    'Çalışanın açık oturumları kapanır. Hesabı daha sonra yeniden açabilirsiniz.',
  ],
  inactivate: ['Pasifleştir', 'Çalışanın erişimi kapanır ve açık oturumları sonlanır.'],
  reactivate: [
    'Yeniden etkinleştir',
    'Çalışan yeniden giriş yapmak için yeni bir geçici şifre alır.',
  ],
  promote: ['Acente sahibi yap', 'Çalışana acente sahibi yetkileri verilir.'],
  demote: [
    'Çalışan yap',
    'Acente sahibi yetkileri kaldırılır. Aşağıdaki çalışan izinleri uygulanır.',
  ],
  transfer: [
    'Sahipliği devret',
    'Sahiplik bu çalışana geçer. Sizin hesabınız çalışan hesabına dönüşür.',
  ],
} as const;
type PersonnelAction = keyof typeof actions;

interface TemporaryAccess {
  readonly password: string;
  readonly name: string | null;
  readonly email: string | null;
}

function TemporaryAccessView({ access, close }: { access: TemporaryAccess; close: () => void }) {
  const [visible, setVisible] = useState(false);
  const [copyMessage, setCopyMessage] = useState('');
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    heading.current?.focus({ preventScroll: true });
    scrollWorkspace(0);
  }, []);
  async function copy() {
    try {
      await navigator.clipboard.writeText(access.password);
      setCopyMessage('Geçici şifre kopyalandı.');
    } catch {
      setCopyMessage('Kopyalanamadı. Şifreyi gösterip elle kopyalayabilirsiniz.');
    }
  }
  return (
    <section className="personnel-editor personnel-receipt" aria-labelledby="temporary-title">
      <ReturnToRecords onClick={close}>Personel listesine dön</ReturnToRecords>
      <h1 id="temporary-title" ref={heading} tabIndex={-1}>
        Geçici şifre · yalnız bir kez
      </h1>
      {access.name && <p>{access.name}</p>}
      <div className="personnel-receipt-notice">
        <CircleAlert aria-hidden="true" size={19} />
        <p>
          Şifre yalnızca bu ekrandan alınabilir. 24 saat geçerlidir. Çalışan ilk girişte yeni
          şifresini belirler.
        </p>
      </div>
      <section className="auth-card personnel-form" aria-label="Yeni giriş bilgisi">
        <h2>Yeni giriş bilgisi</h2>
        {access.email && <p>{access.email}</p>}
        <output className="temporary-secret" aria-label="Geçici şifre">
          {visible ? access.password : '•••• •••• •••• ••••'}
        </output>
        {copyMessage && <p role="status">{copyMessage}</p>}
        <div className="auth-actions">
          <Button variant="outline" onClick={() => setVisible((value) => !value)} type="button">
            {visible ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
            {visible ? 'Şifreyi gizle' : 'Şifreyi göster'}
          </Button>
          <Button variant="outline" onClick={() => void copy()} type="button">
            <Copy aria-hidden="true" /> Kopyala
          </Button>
          <Button onClick={close} type="button">
            Güvenli biçimde kapat
          </Button>
        </div>
      </section>
    </section>
  );
}

const permissionGroups: { title: string; match: (code: string) => boolean }[] = [
  { title: 'Müşteri', match: (code) => code.startsWith('customer.') },
  { title: 'Poliçe', match: (code) => code.startsWith('policy.') },
  {
    title: 'Yenileme ve teklif',
    match: (code) => code.startsWith('renewal.') || code.startsWith('quote.'),
  },
  {
    title: 'Görüşme ve takip',
    match: (code) => code.startsWith('interaction.') || code.startsWith('task.'),
  },
  { title: 'Borç ve tahsilat', match: (code) => code.startsWith('finance.') },
  { title: 'Hasar', match: (code) => code.startsWith('claim.') },
  { title: 'Belgeler', match: (code) => code.startsWith('document.') },
  { title: 'Hassas bilgiler (kimlik, sağlık)', match: (code) => code.startsWith('sensitive.') },
  {
    title: 'Yönetim, rapor ve dışa aktarım',
    match: (code) =>
      ['report.', 'export.', 'audit.', 'catalog.', 'agency.'].some((prefix) =>
        code.startsWith(prefix),
      ),
  },
];
const collectionPermissions = ['finance.read', 'finance.manage'];
function collectionSummary(grants: Grant[]) {
  const has = (code: string) => grants.some((g) => g.permission_code === code);
  if (!has('finance.read')) return 'Tahsilat kapalı';
  if (!has('policy.read') || !has('customer.read')) return 'Tahsilat için izinler eksik';
  return has('finance.manage')
    ? has('finance.correct')
      ? 'Tahsilat ve düzeltme açık'
      : 'Tahsilat girişi açık'
    : 'Tahsilat yalnız görüntüleme';
}
function CollectionPreset({
  grants,
  onChange,
}: {
  grants: Grant[];
  onChange: (value: Grant[]) => void;
}) {
  const has = (code: string) => grants.some((g) => g.permission_code === code);
  const missing = collectionPermissions.filter((code) => !has(code));
  return (
    <div className="vehicle-review-help">
      <strong>Tahsilat girişi</strong>
      <p>
        Çalışan, görebildiği poliçelerde borç açabilir, vade belirleyebilir ve ödeme kaydedebilir.
        Düzeltme izni ayrıca seçilir.
      </p>
      {!has('policy.read') ? (
        <p>Önce Poliçe Görüntüleme iznini seçin.</p>
      ) : missing.length ? (
        <Button
          type="button"
          variant="outline"
          onClick={() =>
            onChange([
              ...grants,
              ...missing.map((permission_code) => ({
                permission_code,
                scope: 'UNSCOPED' as const,
              })),
            ])
          }
        >
          Tahsilat girişini taslağa ekle
        </Button>
      ) : (
        <p role="status">
          Tahsilat izinleri seçili. Değişiklikleri uygulamak için İzinleri kaydet’e basın.
        </p>
      )}
    </div>
  );
}
function PermissionEditor({
  grants,
  onChange,
  owner = false,
}: {
  grants: Grant[];
  onChange: (g: Grant[]) => void;
  owner?: boolean;
}) {
  const id = useId();
  const visible = PERMISSION_CATALOG.filter(
    (p) =>
      !isRetiredPermission(p.code) &&
      (owner ? p.classification === 'SENSITIVE' : !isOwnerOnlyPermission(p.code)),
  );
  // Grouped by work area so the owner reads a handful of headings instead of one long list.
  const groups = permissionGroups
    .map((group) => ({ ...group, items: visible.filter((p) => group.match(p.code)) }))
    .filter((group) => group.items.length);
  return (
    <div className="permission-groups">
      {groups.map((group) => {
        const chosen = group.items.filter(
          (p) => p.code === 'customer.read' || grants.some((g) => g.permission_code === p.code),
        ).length;
        return (
          <details key={group.title} className="permission-group" open>
            <summary>
              {group.title}{' '}
              <small>
                {chosen}/{group.items.length} seçili
              </small>
            </summary>
            <div className="permission-list">{group.items.map((p) => renderPermission(p))}</div>
          </details>
        );
      })}
    </div>
  );
  function renderPermission(p: (typeof PERMISSION_CATALOG)[number]) {
    {
      const g = grants.find((x) => x.permission_code === p.code);
      const sharedCustomerRead = p.code === 'customer.read';
      const titleId = `${id}-${p.code}-title`;
      const descriptionId = `${id}-${p.code}-description`;
      const requiredTitles = p.dependencies
        .map((code) => PERMISSION_CATALOG.find((permission) => permission.code === code)?.title)
        .filter(Boolean);
      return (
        <div key={p.code} className="permission-row">
          <label>
            <input
              type="checkbox"
              aria-labelledby={titleId}
              aria-describedby={descriptionId}
              checked={sharedCustomerRead || !!g}
              disabled={sharedCustomerRead}
              onChange={(e) =>
                onChange(
                  e.target.checked
                    ? [
                        ...grants,
                        {
                          permission_code: p.code,
                          scope: p.scopeKind === 'UNSCOPED' ? 'UNSCOPED' : 'ASSIGNED',
                        },
                      ]
                    : grants.filter((x) => x.permission_code !== p.code),
                )
              }
            />
            <span id={titleId}>{p.title}</span>
            <small id={descriptionId}>
              {sharedCustomerRead
                ? 'Tüm çalışanlar acentedeki müşteri kartlarını görebilir.'
                : p.description}
              {requiredTitles.length > 0 && ` Gerekli izin: ${requiredTitles.join(', ')}.`}
            </small>
          </label>
          {p.scopeKind === 'RECORD_SCOPED' && g && !sharedCustomerRead && (
            <select
              aria-label={`${p.title} kapsamı`}
              value={g.scope}
              onChange={(e) =>
                onChange(
                  grants.map((x) =>
                    x.permission_code === p.code
                      ? { ...x, scope: e.target.value as Grant['scope'] }
                      : x,
                  ),
                )
              }
            >
              <option value="ASSIGNED">Atanan kayıtlar</option>
              <option value="AGENCY">Acente geneli</option>
            </select>
          )}
        </div>
      );
    }
  }
}
export function PersonnelPanel() {
  const listGeneration = useRef(0);
  const [cursor, setCursor] = useState<string | null>(null),
    [nextCursor, setNextCursor] = useState<string | null>(null),
    [previous, setPrevious] = useState<(string | null)[]>([]);
  const [items, setItems] = useState<Person[]>([]),
    [error, setError] = useState(''),
    [listLoading, setListLoading] = useState(true),
    [busy, setBusy] = useState(false),
    [create, setCreate] = useState(false),
    [name, setName] = useState(''),
    [email, setEmail] = useState(''),
    [template, setTemplate] = useState<typeof FULL_PERSONNEL_TEMPLATE | 'personel'>(
      FULL_PERSONNEL_TEMPLATE,
    ),
    [grants, setGrants] = useState<Grant[]>(() => [...createOnboardingTemplateGrants('personel')]);
  const [selected, setSelected] = useState<{ person: Person; kind: PersonnelAction } | null>(null),
    [reason, setReason] = useState(''),
    [temporary, setTemporary] = useState<TemporaryAccess | null>(null);
  async function refresh(pageCursor: string | null = cursor) {
    const generation = ++listGeneration.current;
    setListLoading(true);
    setError('');
    setNextCursor(null);
    try {
      const response = await fetch(
        `/api/personnel?page_size=50${pageCursor ? `&cursor=${encodeURIComponent(pageCursor)}` : ''}`,
        { cache: 'no-store' },
      );
      const data = (await response.json()) as {
        data?: { personnel: Person[]; nextCursor: string | null };
        error?: { code?: string };
      };
      if (generation !== listGeneration.current) return;
      if (!response.ok) {
        setItems([]);
        setError(authErrorMessage(data.error?.code, response.status));
        return;
      }
      setItems(data.data?.personnel ?? []);
      setNextCursor(data.data?.nextCursor ?? null);
    } catch {
      if (generation === listGeneration.current) {
        setItems([]);
        setError('Personel listesi yüklenemedi.');
      }
    } finally {
      if (generation === listGeneration.current) setListLoading(false);
    }
  }
  useEffect(() => {
    void refresh();
    return () => {
      listGeneration.current++;
    };
  }, []);
  async function execute(command: Record<string, unknown>) {
    setBusy(true);
    setError('');
    const key = crypto.randomUUID();
    try {
      const csrfRes = await fetch('/api/auth/csrf-token', { cache: 'no-store' });
      const csrf = (await csrfRes.json()) as { data: { token: string } };
      if (!csrfRes.ok) throw new Error('Oturum yenilenmeli.');
      const headers = {
        'content-type': 'application/json',
        'x-csrf-token': csrf.data.token,
        'idempotency-key': `grant-${key}`,
      };
      const grantRes = await fetch('/api/personnel/owner/grants', {
        method: 'POST',
        headers,
        body: JSON.stringify(command),
        cache: 'no-store',
      });
      const grant = (await grantRes.json()) as {
        data?: { grantEvidenceToken: string };
        error?: { code?: string };
      };
      if (!grantRes.ok || !grant.data)
        throw new Error(authErrorMessage(grant.error?.code, grantRes.status));
      const response = await fetch('/api/personnel/owner/commands', {
        method: 'POST',
        headers: { ...headers, 'idempotency-key': key },
        body: JSON.stringify({ command, grantEvidenceToken: grant.data.grantEvidenceToken }),
        cache: 'no-store',
      });
      const result = (await response.json()) as {
        data?: { temporaryPassword?: string };
        error?: { code?: string };
      };
      if (!response.ok) throw new Error(authErrorMessage(result.error?.code, response.status));
      const password = result.data?.temporaryPassword;
      setTemporary(
        password
          ? {
              password,
              name:
                typeof command.name === 'string'
                  ? command.name
                  : (selected?.person.display_name ?? null),
              email:
                typeof command.email === 'string'
                  ? command.email
                  : (selected?.person.login_email ?? null),
            }
          : null,
      );
      setCreate(false);
      setSelected(null);
      setReason('');
      setName('');
      setEmail('');
      invalidateCsrfToken();
      await refresh();
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Yanıt alınamadı.';
      setError(
        command.kind === 'reset' || command.kind === 'create'
          ? message + ' Geçici şifre alınamadıysa listeyi yenileyip hesabı kontrol edin.'
          : message,
      );
    } finally {
      setBusy(false);
    }
  }
  const editing = create || selected !== null;
  const showingOperation = editing || temporary !== null;
  const editorTitle = useRef<HTMLHeadingElement>(null);
  const listRoot = useRef<HTMLDivElement>(null);
  const listOrigin = useRef<{ target: string; scroll: number } | null>(null);
  useLayoutEffect(() => {
    if (editing) {
      editorTitle.current?.focus({ preventScroll: true });
      scrollWorkspace(0);
    }
  }, [editing]);
  useLayoutEffect(() => {
    if (!showingOperation && !listLoading && listOrigin.current) {
      const target = Array.from(
        listRoot.current?.querySelectorAll<HTMLElement>('[data-personnel-trigger]') ?? [],
      ).find((control) => control.dataset.personnelTrigger === listOrigin.current?.target);
      (target ?? listRoot.current?.querySelector<HTMLElement>('[data-page-title]'))?.focus({
        preventScroll: true,
      });
      scrollWorkspace(listOrigin.current.scroll);
      listOrigin.current = null;
    }
  }, [showingOperation, listLoading]);

  function openAction(person: Person, kind: PersonnelAction, control: HTMLElement) {
    const disclosure = control.closest('details');
    listOrigin.current = {
      target: disclosure ? `${person.id}:operations` : `${person.id}:permissions`,
      scroll: workspaceScrollTop(),
    };
    if (disclosure) disclosure.open = false;
    setSelected({ person, kind });
    setCreate(false);
    setReason('');
    setGrants(
      kind === 'promote'
        ? person.grants.filter(
            (g) =>
              PERMISSION_CATALOG.find((p) => p.code === g.permission_code)?.classification ===
              'SENSITIVE',
          )
        : kind === 'demote'
          ? [...createOnboardingTemplateGrants('personel')]
          : person.grants,
    );
  }

  return (
    <section className="personnel-page" aria-label="Personel yönetimi">
      {error && <p role="alert">{error}</p>}
      <div ref={listRoot} hidden={showingOperation}>
        <PageHeader
          title="Personel ve İzinler"
          action={
            <Button
              variant="default"
              onClick={() => {
                listOrigin.current = { target: 'create', scroll: workspaceScrollTop() };
                setName('');
                setEmail('');
                setCreate(true);
                setSelected(null);
                setTemplate(FULL_PERSONNEL_TEMPLATE);
                setGrants(createOnboardingTemplateGrants('personel'));
              }}
              data-personnel-trigger="create"
              type="button"
            >
              Personel oluştur
            </Button>
          }
        />
        {items.some(
          (p) =>
            p.status === 'ACTIVE' &&
            p.type === 'MEMBER' &&
            !p.grants.some((g) => g.permission_code === 'finance.manage'),
        ) && (
          <p className="vehicle-review-help">
            Ödeme alacak çalışanın satırında <strong>İzinleri düzenle</strong> seçeneğini açın.
            Tahsilat girişini taslağa ekleyip izinleri kaydedin. Çalışan yeniden giriş yapınca
            yetkisi açılır.
          </p>
        )}
        <div className="personnel-table" role="region" aria-label="Çalışan listesi" tabIndex={0}>
          {listLoading ? (
            <p role="status" className="personnel-list-feedback">
              Çalışan hesapları yükleniyor…
            </p>
          ) : items.length === 0 && !error ? (
            <p className="personnel-list-feedback">Çalışan hesabı bulunamadı.</p>
          ) : (
            <table>
              <thead>
                <tr>
                  <th scope="col">Ad / Giriş e-postası</th>
                  <th scope="col">Hesap durumu</th>
                  <th scope="col">İşlemler</th>
                </tr>
              </thead>
              <tbody>
                {items.map((person) => (
                  <tr key={person.id}>
                    <th scope="row">
                      {person.display_name ?? 'Tarihsel çalışan'}
                      <small>{person.login_email ?? 'Yerel giriş henüz kurulmadı'}</small>
                    </th>
                    <td>
                      <div className="personnel-account-status">
                        <span>{person.type === 'OWNER' ? 'Acente sahibi' : 'Çalışan'}</span>
                        <RecordStatus
                          tone={
                            person.status === 'ACTIVE'
                              ? 'success'
                              : person.status === 'SUSPENDED'
                                ? 'waiting'
                                : 'neutral'
                          }
                        >
                          {personnelStatus[person.status] ?? 'Durum bilinmiyor'}
                        </RecordStatus>
                        {person.type === 'MEMBER' && person.status === 'ACTIVE' && (
                          <small>{collectionSummary(person.grants)}</small>
                        )}
                      </div>
                    </td>
                    <td>
                      <div className="personnel-actions">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          data-personnel-trigger={`${person.id}:permissions`}
                          onClick={(event) =>
                            openAction(person, 'permissions', event.currentTarget)
                          }
                        >
                          İzinleri düzenle
                        </Button>
                        <details className="personnel-other-actions">
                          <Button asChild variant="outline" size="sm">
                            <summary data-personnel-trigger={`${person.id}:operations`}>
                              Diğer işlemler <ChevronDown aria-hidden="true" size={14} />
                            </summary>
                          </Button>
                          <div className="personnel-action-menu">
                            {(
                              [
                                'reset',
                                ...(person.status === 'ACTIVE'
                                  ? [
                                      'suspend',
                                      'inactivate',
                                      person.type === 'MEMBER' ? 'promote' : 'demote',
                                      ...(person.type === 'MEMBER' ? ['transfer'] : []),
                                    ]
                                  : ['reactivate']),
                              ] as PersonnelAction[]
                            ).map((kind) => (
                              <Button
                                variant={
                                  kind === 'suspend' || kind === 'inactivate' ? 'danger' : 'ghost'
                                }
                                key={kind}
                                size="sm"
                                onClick={(event) => openAction(person, kind, event.currentTarget)}
                                type="button"
                              >
                                {actions[kind][0]}
                              </Button>
                            ))}
                          </div>
                        </details>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
        <nav aria-label="Personel sayfaları" className="auth-actions">
          {(previous.length > 0 || nextCursor) && (
            <>
              <Button
                variant="outline"
                disabled={previous.length === 0 || busy}
                onClick={() => {
                  const page = previous.at(-1) ?? null;
                  setPrevious(previous.slice(0, -1));
                  setCursor(page);
                  void refresh(page);
                }}
                type="button"
              >
                Önceki sayfa
              </Button>
              <Button
                variant="outline"
                disabled={!nextCursor || busy}
                onClick={() => {
                  if (!nextCursor) return;
                  setPrevious([...previous, cursor]);
                  setCursor(nextCursor);
                  void refresh(nextCursor);
                }}
                type="button"
              >
                Sonraki sayfa
              </Button>
            </>
          )}
          <Button variant="outline" disabled={busy} onClick={() => void refresh()} type="button">
            Listeyi yenile
          </Button>
        </nav>
      </div>
      {editing && (
        <ReturnToRecords
          disabled={busy}
          onClick={() => {
            setCreate(false);
            setSelected(null);
          }}
        >
          Personel listesine dön
        </ReturnToRecords>
      )}
      {create && (
        <section className="personnel-editor">
          <h1 ref={editorTitle} tabIndex={-1}>
            Yeni personel
          </h1>
          <form
            className="auth-card personnel-form"
            onSubmit={(e) => {
              e.preventDefault();
              void execute({
                kind: 'create',
                name,
                email,
                template,
                grants: template === FULL_PERSONNEL_TEMPLATE ? createFullPersonnelGrants() : grants,
              });
            }}
          >
            <div className="personnel-identifiers">
              <label>
                Ad soyad
                <input
                  value={name}
                  maxLength={120}
                  onChange={(e) => setName(e.target.value)}
                  required
                />
              </label>
              <label>
                Giriş e-postası
                <input
                  type="email"
                  autoComplete="off"
                  value={email}
                  maxLength={254}
                  onChange={(e) => setEmail(e.target.value)}
                  required
                />
              </label>
            </div>
            <fieldset className="personnel-permission-mode" disabled={busy}>
              <legend>Çalışan yetkileri</legend>
              <label>
                <input
                  type="radio"
                  name="personnel-permission-mode"
                  checked={template === FULL_PERSONNEL_TEMPLATE}
                  onChange={() => setTemplate(FULL_PERSONNEL_TEMPLATE)}
                />
                <span>Tüm yetkileri ver</span>
              </label>
              <label>
                <input
                  type="radio"
                  name="personnel-permission-mode"
                  checked={template === 'personel'}
                  onChange={() => setTemplate('personel')}
                />
                <span>Kısıtlı yetkiler ver</span>
              </label>
            </fieldset>
            {template === FULL_PERSONNEL_TEMPLATE ? (
              <p>
                <strong>Kimlik ve sağlık bilgilerine erişim de açılır.</strong> Personel hesaplarını
                yalnızca acente sahibi yönetir. Borç ve tahsilat izinleri ayrıca seçilir.
              </p>
            ) : (
              <PermissionEditor grants={grants} onChange={setGrants} />
            )}
            <p>İlk girişte zorunlu şifre değişimi yapılmadan CRM verisi açılmaz.</p>
            <div className="auth-actions">
              <Button
                variant="outline"
                type="button"
                disabled={busy}
                onClick={() => setCreate(false)}
              >
                Vazgeç
              </Button>
              <Button variant="default" disabled={busy} type="submit">
                Onayla ve oluştur
              </Button>
            </div>
          </form>
        </section>
      )}
      {selected && (
        <section className="personnel-editor">
          <h1 ref={editorTitle} tabIndex={-1}>
            {actions[selected.kind][0]}
          </h1>
          <p>
            {selected.kind === 'reset' &&
            (selected.person.status === 'INACTIVE' || selected.person.status === 'SUSPENDED')
              ? 'Geçici şifre oluşturulur. Hesap kapalı kalır.'
              : actions[selected.kind][1]}
          </p>
          <div className="personnel-operation-columns">
            <aside className="personnel-operation-account" aria-label="İlgili çalışan hesabı">
              <UserRound aria-hidden="true" size={20} />
              <div>
                <strong>{selected.person.display_name ?? 'Tarihsel çalışan'}</strong>
                {selected.person.login_email && <p>{selected.person.login_email}</p>}
                <p>
                  {selected.person.type === 'OWNER' ? 'Acente sahibi' : 'Çalışan'} ·{' '}
                  {personnelStatus[selected.person.status] ?? 'Durum bilinmiyor'}
                </p>
              </div>
            </aside>
            <form
              className="auth-card personnel-form"
              onSubmit={(e) => {
                e.preventDefault();
                const command: Record<string, unknown> = {
                  kind: selected.kind,
                  targetId: selected.person.id,
                  expectedVersion: selected.person.version,
                };
                if (selected.kind !== 'permissions') command.reason = reason;
                if (['permissions', 'promote', 'demote'].includes(selected.kind))
                  command.grants = grants;
                if (selected.kind === 'transfer') {
                  command.oldOwnerGrants = [...createOnboardingTemplateGrants('personel')];
                  command.newOwnerGrants = selected.person.grants.filter(
                    (g) =>
                      PERMISSION_CATALOG.find((p) => p.code === g.permission_code)
                        ?.classification === 'SENSITIVE',
                  );
                }
                void execute(command);
              }}
            >
              {selected.kind === 'permissions' && selected.person.type === 'MEMBER' && (
                <div>
                  <p>
                    Standart seçim temel iş izinlerini taslağa ekler. Tüm yetkiler seçimi kimlik ve
                    sağlık izinlerini de içerir. Borç ve tahsilat izinlerini ayrıca seçin.
                  </p>
                  <div className="auth-actions">
                    <Button
                      variant="outline"
                      type="button"
                      onClick={() =>
                        setGrants((current) => {
                          const merged = new Map(
                            current.map((grant) => [grant.permission_code, grant]),
                          );
                          for (const grant of createOnboardingTemplateGrants('personel'))
                            merged.set(grant.permission_code, grant);
                          return [...merged.values()];
                        })
                      }
                    >
                      Standart ortak çalışma izinlerini taslağa uygula
                    </Button>
                    <Button
                      variant="outline"
                      type="button"
                      onClick={() =>
                        setGrants((current) => [
                          ...createFullPersonnelGrants(),
                          ...current.filter((g) => g.permission_code.startsWith('finance.')),
                        ])
                      }
                    >
                      Tüm yetkileri taslağa uygula
                    </Button>
                  </div>
                  <CollectionPreset grants={grants} onChange={setGrants} />
                </div>
              )}
              {['permissions', 'promote', 'demote'].includes(selected.kind) && (
                <PermissionEditor
                  grants={grants}
                  onChange={setGrants}
                  owner={
                    selected.kind === 'promote' ||
                    (selected.kind === 'permissions' && selected.person.type === 'OWNER')
                  }
                />
              )}
              {selected.kind !== 'permissions' && (
                <label>
                  Gerekçe
                  <textarea
                    value={reason}
                    minLength={3}
                    maxLength={500}
                    onChange={(e) => setReason(e.target.value)}
                    required
                  />
                </label>
              )}
              <div className="auth-actions">
                <Button
                  variant="outline"
                  type="button"
                  disabled={busy}
                  onClick={() => setSelected(null)}
                >
                  Vazgeç
                </Button>
                <Button
                  variant={
                    ['suspend', 'inactivate', 'demote', 'transfer'].includes(selected.kind)
                      ? 'danger'
                      : 'default'
                  }
                  disabled={busy}
                  type="submit"
                >
                  {selected.kind === 'permissions' ? 'İzinleri kaydet' : 'İşlemi onayla'}
                </Button>
              </div>
            </form>
          </div>
        </section>
      )}
      {temporary && <TemporaryAccessView access={temporary} close={() => setTemporary(null)} />}
    </section>
  );
}
