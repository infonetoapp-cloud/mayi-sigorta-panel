import { CatalogsPanel } from '../components/CatalogsPanel';
import { AgencySettingsPanel } from '../components/AgencySettingsPanel';

export default function CompatibilityPage({ page }: { page: 'catalogs' | 'agency-settings' }) {
  return (
    <div className="legacy-content">
      {page === 'catalogs' ? <CatalogsPanel /> : <AgencySettingsPanel />}
    </div>
  );
}
