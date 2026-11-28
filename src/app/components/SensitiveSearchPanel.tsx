import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import type { CustomerDto, ApiResponse } from '../../shared/types';
import { parseAppError, type AppErrorInfo } from '../auth-errors';
import { getCsrfToken } from '../csrf';
import { ArrowRight, IdCard, Search } from 'lucide-react';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { CustomerEditDialog } from './CustomerEditDialog';

interface SensitiveSearchPanelProps {
  readonly onSelectCustomer: (customerId: string) => void;
  readonly onClose: () => void;
}

export function SensitiveSearchPanel({ onSelectCustomer, onClose }: SensitiveSearchPanelProps) {
  const id = useId();
  const numberInput = useRef<HTMLInputElement>(null);
  const active = useRef<AbortController | null>(null);
  const [identityType, setIdentityType] = useState<'TCKN' | 'VKN'>('TCKN');
  const [identityValue, setIdentityValue] = useState('');
  const [results, setResults] = useState<CustomerDto[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<AppErrorInfo | null>(null);

  useEffect(() => () => active.current?.abort(), []);

  async function handleSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (active.current || !identityValue.trim()) return;
    const reader = new AbortController();
    active.current = reader;
    setLoading(true);
    setError(null);
    setResults(null);
    try {
      const csrfToken = await getCsrfToken(reader.signal);
      reader.signal.throwIfAborted();
      // The identifier is sent in the request body only.
      const res = await fetch('/api/customers/search-sensitive', {
        method: 'POST',
        signal: reader.signal,
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken },
        body: JSON.stringify({ identityType, identityValue: identityValue.trim() }),
      });
      const json = (await res.json().catch(() => null)) as ApiResponse<CustomerDto[]> | null;
      reader.signal.throwIfAborted();
      if (res.ok && json?.success && Array.isArray(json.data)) setResults(json.data);
      else setError(parseAppError(res.status, json?.success === false ? json.error : null));
    } catch (error) {
      if (!reader.signal.aborted) setError(parseAppError(undefined, undefined, error));
    } finally {
      active.current = null;
      if (!reader.signal.aborted) setLoading(false);
    }
  }

  function clearResult() {
    setResults(null);
    setError(null);
  }

  return (
    <CustomerEditDialog
      title="Kimlik numarasıyla ara"
      searchPanel
      onDismiss={onClose}
      closeLabel="Kimlik aramasını kapat"
      descriptionId={id + '-description'}
    >
      <section className="customer-identity-search" aria-label="Kimlik arama alanı">
        <p className="customer-identity-hint" id={id + '-description'}>
          <IdCard size={19} aria-hidden="true" /> Numaranın tamamını girerek müşteriyi bulun.
        </p>
        <form onSubmit={handleSearch} aria-label="Kimlik numarası araması">
          <div>
            <label htmlFor={id + '-type'}>Numara türü</label>
            <select
              id={id + '-type'}
              value={identityType}
              disabled={loading}
              onChange={(event) => {
                setIdentityType(event.target.value as 'TCKN' | 'VKN');
                setIdentityValue('');
                clearResult();
              }}
            >
              <option value="TCKN">T.C. kimlik numarası</option>
              <option value="VKN">Vergi kimlik numarası</option>
            </select>
          </div>
          <div>
            <label htmlFor={id + '-value'}>Kimlik numarası</label>
            <Input
              id={id + '-value'}
              ref={numberInput}
              type="text"
              inputMode="numeric"
              autoComplete="off"
              required
              disabled={loading}
              placeholder="Numaranın tamamını girin"
              maxLength={identityType === 'TCKN' ? 11 : 10}
              value={identityValue}
              onChange={(event) => {
                setIdentityValue(event.target.value);
                clearResult();
              }}
            />
          </div>
          <div className="customer-identity-search-actions">
            <Button className="directory-search-submit" type="submit" disabled={loading}>
              <Search aria-hidden="true" />
              {loading ? 'Aranıyor…' : 'Ara'}
            </Button>
            <Button
              variant="ghost"
              disabled={loading || !identityValue}
              onClick={() => {
                setIdentityValue('');
                clearResult();
                numberInput.current?.focus();
              }}
            >
              Temizle
            </Button>
          </div>
        </form>
        {error && (
          <p role="alert" className="customer-error">
            {error.message}
          </p>
        )}
        {results?.length === 0 && <p role="status">Eşleşen müşteri kaydı bulunamadı.</p>}
        {!!results?.length && (
          <ul className="customer-identity-results">
            {results.map((customer) => (
              <li key={customer.id}>
                <div>
                  <strong>{customer.displayName}</strong>
                  <small>
                    {customer.type === 'COMPANY' ? 'Kurumsal' : 'Bireysel'}
                    {customer.identityMasked ? ' · ' + customer.identityMasked : ''}
                  </small>
                </div>
                <Button variant="outline" onClick={() => onSelectCustomer(customer.id)}>
                  Profili aç <ArrowRight aria-hidden="true" />
                </Button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </CustomerEditDialog>
  );
}
