import { Component, lazy, Suspense, type ReactNode } from 'react';
import { Activity, ArrowRight, CircleAlert, FileQuestion, ShieldAlert } from 'lucide-react';
import { Link, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router';
import type { AuthSessionDto } from './AuthShell';
import { AppShell } from './components/layout/AppShell';
import { PageHeader, WorkspaceFeedback } from './components/layout/PageContainer';
import { AGENCY_OPERATIONS_PATH, navigation, RENEWALS_HOME } from './components/layout/navigation';
import { BackLink } from './components/layout/BackLink';
import { Button } from './components/ui/button';
import { WorkNavigationProvider } from './pages/today-work/work-navigation';
import { CustomerListContextProvider } from './pages/customers/customer-list-context';
import { workspacePageImports } from './workspace-page-imports';

const CompatibilityPage = lazy(workspacePageImports['/catalogs']);
const CustomerListPage = lazy(workspacePageImports['/customers']);
const CustomerProfilePage = lazy(() => import('./pages/customers/CustomerProfilePage'));
const CustomerCreatePage = lazy(() => import('./pages/customers/CustomerCreatePage'));
const PolicyListPage = lazy(workspacePageImports['/policies']);
const PolicyDetailPage = lazy(() => import('./pages/policies/PolicyDetailPage'));
const PolicyFormPage = lazy(() => import('./pages/policies/PolicyFormPage'));
const LegacyTaskLink = lazy(workspacePageImports['/today-work']);
const RenewalListPage = lazy(workspacePageImports['/renewals']);
const RenewalDetailPage = lazy(() => import('./pages/renewals/RenewalDetailPage'));
const RenewalAnalysisPage = lazy(() => import('./pages/renewals/RenewalAnalysisPage'));
const FinancePage = lazy(workspacePageImports['/finance']);
const ClaimsPage = lazy(workspacePageImports['/claims']);
const SalesCasePage = lazy(() => import('./pages/sales/SalesCases'));
const GeneralTaskPage = lazy(() => import('./pages/today-work/GeneralTaskPage'));
const PersonnelPage = lazy(workspacePageImports['/personnel']);
const OperationsReadinessPage = lazy(() => import('./pages/OperationsReadinessPage'));

class PageBoundary extends Component<
  { children: ReactNode; resetKey: string },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidUpdate(previous: Readonly<{ children: ReactNode; resetKey: string }>) {
    if (previous.resetKey !== this.props.resetKey && this.state.failed)
      this.setState({ failed: false });
  }
  render() {
    return this.state.failed ? (
      <WorkspaceFeedback
        icon={CircleAlert}
        title="Kayıtlar açılamadı"
        description="Bağlantınızı kontrol edip yeniden deneyin."
        alert
      >
        <Button asChild>
          <a href="">
            <ArrowRight aria-hidden="true" size={17} /> Yeniden dene
          </a>
        </Button>
      </WorkspaceFeedback>
    ) : (
      this.props.children
    );
  }
}
function DeniedPage({
  description = 'Bu bölümü yalnız acente sahibi açabilir.',
}: {
  description?: string;
}) {
  return (
    <WorkspaceFeedback icon={ShieldAlert} title="Erişim izni gerekli" description={description}>
      <Button asChild>
        <Link to={RENEWALS_HOME}>
          <ArrowRight aria-hidden="true" size={17} /> Yenilemelere dön
        </Link>
      </Button>
    </WorkspaceFeedback>
  );
}
function PasswordPage({ renderPassword }: { renderPassword: (done: () => void) => ReactNode }) {
  const navigate = useNavigate();
  return (
    <>
      <BackLink to={RENEWALS_HOME}>Yenilemelere dön</BackLink>
      {renderPassword(() => {
        void navigate(RENEWALS_HOME);
      })}
    </>
  );
}
export function AuthenticatedApp({
  session,
  busy,
  onLogout,
  onReauth,
  renderPassword,
  error,
  reauth,
}: {
  session: AuthSessionDto;
  busy: boolean;
  onLogout: () => void;
  onReauth: () => void;
  renderPassword: (done: () => void) => ReactNode;
  error: string;
  reauth: ReactNode;
}) {
  const { search } = useLocation();
  const oldLink = new URLSearchParams(search);
  const customerId = oldLink.get('customerId');
  const policyId = oldLink.get('policyId');
  return (
    <WorkNavigationProvider key={`${session.email}:${session.isOwner}`}>
      <CustomerListContextProvider>
        <AppShell session={session} busy={busy} onLogout={onLogout} onReauth={onReauth}>
          {error && <p role="alert">{error}</p>}
          {reauth}
          <Routes>
            <Route
              path="/tasks/:taskId"
              element={
                <PageBoundary resetKey="general-task">
                  <Suspense fallback={<p role="status">Takip yükleniyor…</p>}>
                    <GeneralTaskPage />
                  </Suspense>
                </PageBoundary>
              }
            />
            <Route
              path="/sales-cases/:caseId"
              element={
                <PageBoundary resetKey="sales-case">
                  <Suspense fallback={<p role="status">Çalışma yükleniyor…</p>}>
                    <SalesCasePage />
                  </Suspense>
                </PageBoundary>
              }
            />
            <Route
              path="/claims"
              element={
                !session.isOwner && !session.permissions?.includes('claim.read') ? (
                  <DeniedPage description="Hasar dosyalarını görmek için acente sahibinden erişim isteyin." />
                ) : (
                  <PageBoundary resetKey="claims">
                    <Suspense fallback={<p role="status">Hasar dosyaları yükleniyor…</p>}>
                      <ClaimsPage />
                    </Suspense>
                  </PageBoundary>
                )
              }
            />
            <Route
              path="/finance"
              element={
                !session.isOwner && !session.permissions?.includes('finance.read') ? (
                  <DeniedPage description="Tahsilatları görmek için acente sahibinden erişim isteyin." />
                ) : (
                  <PageBoundary resetKey="finance">
                    <Suspense fallback={<p role="status">Tahsilatlar yükleniyor…</p>}>
                      <FinancePage />
                    </Suspense>
                  </PageBoundary>
                )
              }
            />
            {['/', '/overview', '/workload'].map((path) => (
              <Route key={path} path={path} element={<Navigate to={RENEWALS_HOME} replace />} />
            ))}
            <Route
              path="/today-work"
              element={
                !/^[a-zA-Z0-9_-]{1,128}$/.test(oldLink.get('task') ?? '') ? (
                  <Navigate to="/renewals" replace />
                ) : (
                  <PageBoundary resetKey="today-work">
                    <Suspense fallback={<p role="status">Sayfa yükleniyor…</p>}>
                      <LegacyTaskLink
                        key={search}
                        taskId={oldLink.get('task')!}
                        queue={oldLink.get('queue')}
                        section={oldLink.get('work')}
                      />
                    </Suspense>
                  </PageBoundary>
                )
              }
            />
            <Route
              path="/today-work/legacy"
              element={<Navigate to={'/today-work' + search} replace />}
            />
            <Route
              path={RENEWALS_HOME}
              element={
                <PageBoundary resetKey="renewals">
                  <Suspense fallback={<p role="status">Sayfa yükleniyor…</p>}>
                    <RenewalListPage />
                  </Suspense>
                </PageBoundary>
              }
            />
            <Route
              path="/renewals/analysis"
              element={
                <PageBoundary resetKey="renewal-analysis">
                  <Suspense fallback={<p role="status">Sayfa yükleniyor…</p>}>
                    <RenewalAnalysisPage owner={session.isOwner} />
                  </Suspense>
                </PageBoundary>
              }
            />
            <Route
              path="/renewals/:renewalId"
              element={
                <PageBoundary resetKey="renewal-detail">
                  <Suspense fallback={<p role="status">Sayfa yükleniyor…</p>}>
                    <RenewalDetailPage />
                  </Suspense>
                </PageBoundary>
              }
            />
            <Route
              path="/customers"
              element={
                <PageBoundary resetKey="customers">
                  <Suspense fallback={<p role="status">Sayfa yükleniyor…</p>}>
                    <CustomerListPage />
                  </Suspense>
                </PageBoundary>
              }
            />
            <Route
              path="/customers/:customerId"
              element={
                <PageBoundary resetKey="customer-profile">
                  <Suspense fallback={<p role="status">Sayfa yükleniyor…</p>}>
                    <CustomerProfilePage />
                  </Suspense>
                </PageBoundary>
              }
            />
            <Route
              path="/customers/new"
              element={
                <PageBoundary resetKey="customer-create">
                  <Suspense fallback={<p role="status">Sayfa yükleniyor…</p>}>
                    <CustomerCreatePage />
                  </Suspense>
                </PageBoundary>
              }
            />
            <Route
              path="/customers/legacy"
              element={
                <Navigate
                  replace
                  to={
                    customerId
                      ? '/customers/' + encodeURIComponent(customerId)
                      : '/customers' + search
                  }
                />
              }
            />
            <Route
              path="/customers/:customerId/advanced"
              element={
                <PageBoundary resetKey="customer-management">
                  <Suspense fallback={<p role="status">Müşteri yükleniyor…</p>}>
                    <CustomerProfilePage />
                  </Suspense>
                </PageBoundary>
              }
            />
            {[
              { path: '/policies', page: <PolicyListPage /> },
              {
                path: '/policies/legacy',
                page: (
                  <Navigate
                    replace
                    to={
                      policyId
                        ? '/policies/' + encodeURIComponent(policyId)
                        : customerId
                          ? '/policies/new?customerId=' + encodeURIComponent(customerId)
                          : '/policies' + search
                    }
                  />
                ),
              },
              { path: '/policies/new', page: <PolicyFormPage /> },
              { path: '/policies/:policyId/edit', page: <PolicyFormPage /> },
              { path: '/policies/:policyId', page: <PolicyDetailPage /> },
            ].map(({ path, page }) => (
              <Route
                key={path}
                path={path}
                element={
                  <PageBoundary resetKey={path}>
                    <Suspense fallback={<p role="status">Sayfa yükleniyor…</p>}>{page}</Suspense>
                  </PageBoundary>
                }
              />
            ))}
            {navigation
              .filter(
                (item) =>
                  item.path === '/agency-settings' ||
                  item.path === '/catalogs' ||
                  item.path === '/personnel',
              )
              .map((item) => (
                <Route
                  key={item.path}
                  path={item.path}
                  element={
                    item.ownerOnly && !session.isOwner ? (
                      <DeniedPage />
                    ) : (
                      <>
                        {item.path !== '/personnel' && item.path !== '/catalogs' && (
                          <PageHeader
                            title={item.label}
                            description={item.description}
                            action={
                              session.isOwner && (
                                <Button asChild variant="outline">
                                  <Link to={AGENCY_OPERATIONS_PATH}>
                                    <Activity aria-hidden="true" /> Sistem Durumu
                                  </Link>
                                </Button>
                              )
                            }
                          />
                        )}
                        <PageBoundary resetKey={item.path}>
                          <Suspense fallback={<p role="status">Sayfa yükleniyor…</p>}>
                            {item.path === '/personnel' ? (
                              <PersonnelPage />
                            ) : (
                              <CompatibilityPage
                                page={item.path === '/catalogs' ? 'catalogs' : 'agency-settings'}
                              />
                            )}
                          </Suspense>
                        </PageBoundary>
                      </>
                    )
                  }
                />
              ))}
            <Route
              path="/ops/readiness"
              element={<Navigate to={AGENCY_OPERATIONS_PATH} replace />}
            />
            <Route
              path={AGENCY_OPERATIONS_PATH}
              element={
                session.isOwner ? (
                  <PageBoundary resetKey="operations-readiness">
                    <Suspense fallback={<p role="status">İşletim durumu yükleniyor…</p>}>
                      <OperationsReadinessPage />
                    </Suspense>
                  </PageBoundary>
                ) : (
                  <DeniedPage />
                )
              }
            />
            <Route
              path="/account/password"
              element={<PasswordPage renderPassword={renderPassword} />}
            />
            <Route
              path="*"
              element={
                <WorkspaceFeedback
                  icon={FileQuestion}
                  title="Sayfa bulunamadı"
                  description="Bu bağlantı artık geçerli olmayabilir."
                >
                  <Button asChild>
                    <Link to={RENEWALS_HOME}>
                      <ArrowRight aria-hidden="true" size={17} /> Yenilemelere dön
                    </Link>
                  </Button>
                </WorkspaceFeedback>
              }
            />
          </Routes>
        </AppShell>
      </CustomerListContextProvider>
    </WorkNavigationProvider>
  );
}
