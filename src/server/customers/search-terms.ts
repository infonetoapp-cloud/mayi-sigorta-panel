/**
 * Y3 — İndeksli müşteri araması.
 *
 * `customer_search_terms` tablosu 0047 migration'ındaki tetikleyicilerle doldurulur. Buradaki katlama ve
 * belirteç kuralları SQL ifadeleriyle birebir aynıdır (tests/customer-search.test.ts karşılaştırır):
 * - Katlama: İ/I/ı→i, Ş/ş→s, Ğ/ğ→g, Ü/ü→u, Ö/ö→o, Ç/ç→c; ardından yalnız ASCII küçük harf.
 * - Ad: ayraçlar (sekme, satır sonu, . , - / ( ) & " \ ' ; : +) boşluğa çevrilir, boşlukla bölünür.
 * - E-posta: kırpılmış ve katlanmış tam değer tek belirteçtir.
 * - Telefon: yalnız rakamlar; Türkiye numarası için 10 haneli ulusal biçim, başında 0 ve 90 olanlar.
 * - Her belirteç en fazla 64 karakterdir.
 * 0054 adı kelime içinden de bulur. Telefon ve e-posta yalnız önek eşleşmesi kullanır.
 */

export const SEARCH_TERM_MAX_LENGTH = 64;
export const SEARCH_MIN_LENGTH = 2;
export const SEARCH_MAX_WORDS = 4;

const TURKISH_FOLD: ReadonlyArray<readonly [RegExp, string]> = [
  [/[İIı]/gu, 'i'],
  [/[Şş]/gu, 's'],
  [/[Ğğ]/gu, 'g'],
  [/[Üü]/gu, 'u'],
  [/[Öö]/gu, 'o'],
  [/[Çç]/gu, 'c'],
];
const SEPARATORS = /[\t\n\r.,\-/()&"\\';:+]/gu;

export function foldSearchText(value: string): string {
  let folded = value;
  for (const [pattern, replacement] of TURKISH_FOLD) folded = folded.replace(pattern, replacement);
  // SQLite lower() yalnız ASCII harfleri küçültür; aynı davranış korunur.
  return folded.replace(/[A-Z]/gu, (letter) => letter.toLowerCase());
}

const cap = (value: string) => Array.from(value).slice(0, SEARCH_TERM_MAX_LENGTH).join('');

function nameWords(value: string): string[] {
  return foldSearchText(value)
    .replace(SEPARATORS, ' ')
    .split(' ')
    .filter((word) => word !== '')
    .map(cap);
}

function phoneDigits(value: string): string {
  return value.replace(/[ \-()+./]/gu, '');
}

function nationalPhone(digits: string): string | null {
  if (digits.length === 12 && digits.startsWith('90')) return digits.slice(2);
  if (digits.length === 11 && digits.startsWith('0')) return digits.slice(1);
  if (digits.length === 10) return digits;
  return null;
}

/** Bir müşteri satırının indeks belirteçleri (tetikleyicinin JS karşılığı; testlerde kullanılır). */
export function customerIndexTerms(row: {
  display_name: string;
  email: string | null;
  phone: string | null;
}): string[] {
  const terms = new Set(nameWords(row.display_name));
  if (row.email !== null && row.email.trim() !== '')
    terms.add(cap(foldSearchText(row.email.trim())));
  const digits = phoneDigits(row.phone ?? '');
  if (digits.length >= 3 && /^[0-9]+$/u.test(digits)) {
    terms.add(cap(digits));
    const national = nationalPhone(digits);
    if (national !== null)
      for (const form of [national, `0${national}`, `90${national}`]) terms.add(form);
  }
  return [...terms].filter((term) => term !== '').sort();
}

export class CustomerSearchTermError extends Error {
  constructor() {
    super('CUSTOMER_SEARCH_TOO_SHORT');
  }
}

/**
 * Kullanıcının arama metnini önek belirteçlerine çevirir.
 * - Telefon gibi görünen metin (rakam ve telefon ayraçları, en az 3 rakam) tek rakam belirtecidir.
 * - `@` içeren metin tek e-posta belirtecidir.
 * - Diğerleri kelimelere bölünür; tek karakterli kelimeler (başka kelime varsa) atlanır, en fazla 4 kelime.
 */
export function customerSearchTokens(input: string): string[] {
  const text = input.normalize('NFC').trim();
  const digits = phoneDigits(text);
  if (/^[0-9 \-()+./]+$/u.test(text) && /^[0-9]+$/u.test(digits) && digits.length >= 3)
    return [cap(digits)];
  if (text.includes('@')) {
    const email = cap(foldSearchText(text));
    if (Array.from(email).length < SEARCH_MIN_LENGTH) throw new CustomerSearchTermError();
    return [email];
  }
  const words = [...new Set(nameWords(text))];
  const useful = words.filter((word) => Array.from(word).length >= SEARCH_MIN_LENGTH);
  if (!useful.length) throw new CustomerSearchTermError();
  // En uzun kelimeler en seçici olanlardır.
  return useful
    .sort((a, b) => Array.from(b).length - Array.from(a).length)
    .slice(0, SEARCH_MAX_WORDS);
}

/** Önek aralığının üst sınırı: BINARY karşılaştırmada önekle başlayan her değerden büyük. */
export const prefixUpperBound = (prefix: string) => `${prefix}\u{10FFFF}`;

/**
 * Belirteçlerin hepsine uyan müşteri kimlikleri. D1 birleşik SELECT'i 5 terimle sınırlar; bu yüzden
 * INTERSECT yerine iç içe IN kullanılır: en seçici (en uzun) kelime dış aralığı, diğerleri süzgeci verir.
 * SQL yalnız sabit metin içerir; değerler bağlanır.
 */
export function customerIdsMatchingSql(
  agencyId: string,
  tokens: readonly string[],
  combine = false,
) {
  let sql = '';
  const params: string[] = [];
  for (const token of [...tokens].reverse()) {
    const suffix = !token.includes('@') && !/^\d+$/.test(token);
    const range = (column: string) => `agency_id=? AND ${column}>=? AND ${column}<?`;
    const terms = `SELECT customer_id FROM customer_search_terms WHERE ${range('term')}`;
    const matches = suffix
      ? `${terms} UNION ALL SELECT customer_id FROM customer_search_suffixes WHERE ${range('suffix')}`
      : terms;
    if (combine && tokens.length === 1)
      return {
        sql: matches,
        params: suffix
          ? [agencyId, token, prefixUpperBound(token), agencyId, token, prefixUpperBound(token)]
          : [agencyId, token, prefixUpperBound(token)],
      };
    sql = `SELECT DISTINCT customer_id FROM (${matches})${sql ? ` WHERE customer_id IN (${sql})` : ''}`;
    const values = [agencyId, token, prefixUpperBound(token)];
    params.unshift(...values, ...(suffix ? values : []));
  }
  return { sql, params };
}
