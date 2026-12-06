import { useId, useState } from 'react';
import { MAX_CUSTOMER_OCCUPATION_LENGTH } from '../../../shared/customer-profile';
import { Input } from '../../components/ui/input';

// Common Turkish job titles, using İŞKUR terminology and ISCO-08 coverage.
const occupations = [
  'Akademisyen',
  'Aşçı',
  'Avukat',
  'Bankacı',
  'Berber',
  'Bilgisayar Mühendisi',
  'Çiftçi',
  'Depo Görevlisi',
  'Diş Hekimi',
  'Eczacı',
  'Elektrikçi',
  'Elektrik Mühendisi',
  'Finans Uzmanı',
  'Fizyoterapist',
  'Garson',
  'Grafik Tasarımcı',
  'Güvenlik Görevlisi',
  'Hekim',
  'Hemşire',
  'İç Mimar',
  'İnsan Kaynakları Uzmanı',
  'İnşaat Mühendisi',
  'Kasiyer',
  'Kuaför',
  'Kurye',
  'Lojistik Uzmanı',
  'Mağaza Müdürü',
  'Makine Mühendisi',
  'Marangoz',
  'Mimar',
  'Muhasebeci',
  'Müzisyen',
  'Öğretmen',
  'Pazarlama Uzmanı',
  'Pilot',
  'Polis Memuru',
  'Psikolog',
  'Satış Danışmanı',
  'Sekreter',
  'Sigorta Danışmanı',
  'Şoför',
  'Teknisyen',
  'Temizlik Görevlisi',
  'Terzi',
  'Veteriner Hekim',
  'Yazılım Geliştirici',
  'Yönetici',
].sort(new Intl.Collator('tr').compare);

export function isListedOccupation(value: string) {
  return occupations.includes(value);
}

export function CustomerOccupationField({
  value,
  onChange,
  filtering = false,
}: {
  value: string;
  onChange: (value: string) => void;
  filtering?: boolean;
}) {
  const id = useId();
  const [custom, setCustom] = useState(false);
  const manual = custom || (!!value && !isListedOccupation(value));
  return (
    <div className="customer-occupation-field">
      <label htmlFor={id}>Meslek</label>
      <select
        id={id}
        value={manual ? 'other' : value}
        onChange={(event) => {
          const choice = event.target.value;
          setCustom(choice === 'other');
          onChange(choice === 'other' ? '' : choice);
        }}
      >
        <option value="">{filtering ? 'Tüm meslekler' : 'Belirtilmedi'}</option>
        {occupations.map((item) => (
          <option key={item}>{item}</option>
        ))}
        <option value="other">Diğer</option>
      </select>
      {manual && (
        <label>
          {filtering ? 'Meslek adıyla ara' : 'Diğer meslek'}
          <Input
            autoComplete="off"
            maxLength={MAX_CUSTOMER_OCCUPATION_LENGTH}
            value={value}
            onChange={(event) => onChange(event.target.value)}
          />
        </label>
      )}
    </div>
  );
}
