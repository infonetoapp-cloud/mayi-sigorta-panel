const normalize = (value: string) =>
  value
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');

export function findAnadoluInsurer<T extends { name: string; code?: string }>(
  insurers: readonly T[],
): T | undefined {
  const byCode = insurers.filter((item) =>
    ['ANADOLU', 'ANADOLUSIGORTA'].includes(normalize(item.code ?? '')),
  );
  if (byCode.length === 1) return byCode[0];
  const byName = insurers.filter((item) => normalize(item.name) === 'ANADOLUSIGORTA');
  return byName.length === 1 ? byName[0] : undefined;
}
