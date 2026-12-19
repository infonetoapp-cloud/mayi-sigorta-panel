// Same Turkish letter equivalences as the customer directory, for already visible rows.
export const searchText = (value: string) =>
  value
    .normalize('NFKC')
    .toLocaleLowerCase('tr-TR')
    .replaceAll('ı', 'i')
    .normalize('NFD')
    .replace(/\p{M}|[\s.()+/-]/gu, '');
