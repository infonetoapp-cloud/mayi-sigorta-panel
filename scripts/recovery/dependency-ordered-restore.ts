// Uzak D1 geri yüklemesi için veri satırlarını FK bağımlılık sırasına dizer.
//
// Neden: Yerel dışa aktarım satırları tablo adına göre alfabetik verir. D1 dosya aktarımı işi
// parçalara böler ve PRAGMA defer_foreign_keys'i parçalar arasında korumaz; ebeveyninden önce gelen
// satır aktarımı "D1 DB was reset" ile geri sardırır (B1 tatbikatı, 8 Aralık 2026).
//
// Yöntem: Şemadaki FK grafiği güçlü bağlı bileşenlere (SCC) ayrılır ve ebeveyn önce sıralanır.
// Döngüsüz tablolar dosya aktarımıyla (anlık FK denetimi geçer) gönderilir. Döngülü gruplar ve
// kendine başvuran tablolar tek bir toplu komutta, işlem sonuna ertelenmiş FK denetimiyle gönderilir.
import { DatabaseSync } from 'node:sqlite';
import { iterateDerivedRestoreStatements } from './ordered-d1-import';

export type RestoreStepKind = 'FILE' | 'DEFERRED_BATCH';
export interface RestoreStep {
  readonly kind: RestoreStepKind;
  readonly sql: string;
  readonly tables: readonly string[];
  readonly statements: number;
  readonly bytes: number;
}

/** Windows komut satırı ~32 KB; kaçış payıyla toplu komut gövdesi bu sınırı aşamaz. */
export const DEFERRED_BATCH_LIMIT_BYTES = 16 * 1024;
const DEFER = 'PRAGMA defer_foreign_keys=ON;';

const fail = (code: string): never => {
  throw new Error(code);
};
const unquote = (token: string) => token.replace(/^["`[]|["`\]]$/gu, '');

/** Şema SQL'inden tablo → başvurduğu tablolar grafiği. */
function foreignKeyGraph(schemaSql: string) {
  const db = new DatabaseSync(':memory:', { allowExtension: false });
  try {
    db.exec(schemaSql);
    const tables = db
      .prepare(
        `SELECT name FROM sqlite_master WHERE type='table'
         AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY name`,
      )
      .all()
      .map((row) => String(row.name));
    const parents = new Map<string, Set<string>>();
    for (const table of tables) {
      if (!/^[A-Za-z0-9_]{1,64}$/u.test(table)) fail('RESTORE_TABLE_NAME_INVALID');
      parents.set(
        table,
        new Set(
          db
            .prepare(`PRAGMA foreign_key_list("${table}")`)
            .all()
            .map((row) => String(row.table)),
        ),
      );
    }
    return { tables, parents };
  } finally {
    db.close();
  }
}

/** Tarjan: bileşenler ebeveynleri önce gelecek sırada döner. */
function orderedComponents(tables: readonly string[], parents: Map<string, Set<string>>) {
  let next = 0;
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const components: string[][] = [];
  const visit = (table: string) => {
    index.set(table, next);
    low.set(table, next++);
    stack.push(table);
    onStack.add(table);
    for (const parent of parents.get(table) ?? []) {
      if (!parents.has(parent)) continue;
      if (!index.has(parent)) {
        visit(parent);
        low.set(table, Math.min(low.get(table)!, low.get(parent)!));
      } else if (onStack.has(parent)) low.set(table, Math.min(low.get(table)!, index.get(parent)!));
    }
    if (low.get(table) === index.get(table)) {
      const component: string[] = [];
      let member: string;
      do {
        member = stack.pop()!;
        onStack.delete(member);
        component.push(member);
      } while (member !== table);
      components.push(component.sort());
    }
  };
  for (const table of tables) if (!index.has(table)) visit(table);
  return components;
}

/**
 * Türetilmiş geri yükleme SQL'indeki veri ifadelerini adımlara böler. Şema ve tetikleyiciler
 * bu planın dışındadır: önce şema, sonra bu adımlar, en son tetikleyici/görünüm uygulanır.
 */
export function planDependencyOrderedRestore(
  derivedSql: string,
  schemaSql: string,
  batchLimit = DEFERRED_BATCH_LIMIT_BYTES,
): RestoreStep[] {
  const { tables, parents } = foreignKeyGraph(schemaSql);
  const rows = new Map<string, string[]>(tables.map((table) => [table, []]));
  const sequence: string[] = [];
  for (const statement of iterateDerivedRestoreStatements(derivedSql)) {
    const tokens = statement.tokens.map((token) => token.toUpperCase());
    if (tokens[0] === 'INSERT') {
      const table = unquote(statement.tokens[2] ?? '');
      if (table.toLowerCase() === 'sqlite_sequence') sequence.push(statement.sql);
      else (rows.get(table) ?? fail('RESTORE_UNKNOWN_TABLE')).push(statement.sql);
    } else if (tokens.join(' ') === 'DELETE FROM SQLITE_SEQUENCE') sequence.push(statement.sql);
  }

  const steps: RestoreStep[] = [];
  let file: { sql: string[]; tables: string[] } = { sql: [], tables: [] };
  const flushFile = () => {
    if (!file.sql.length) return;
    const sql = file.sql.join('\n');
    steps.push({
      kind: 'FILE',
      sql,
      tables: file.tables,
      statements: file.sql.length,
      bytes: Buffer.byteLength(sql),
    });
    file = { sql: [], tables: [] };
  };
  for (const component of orderedComponents(tables, parents)) {
    const statements = component.flatMap((table) => rows.get(table) ?? []);
    if (!statements.length) continue;
    const deferred =
      component.length > 1 || component.some((table) => parents.get(table)?.has(table));
    if (!deferred) {
      file.sql.push(...statements);
      file.tables.push(...component);
      continue;
    }
    flushFile();
    const sql = `${DEFER}\n${statements.join('\n')}`;
    const bytes = Buffer.byteLength(sql);
    if (bytes > batchLimit) fail('DEFERRED_UNIT_TOO_LARGE');
    steps.push({
      kind: 'DEFERRED_BATCH',
      sql,
      tables: component,
      statements: statements.length,
      bytes,
    });
  }
  file.sql.push(...sequence);
  flushFile();
  return steps;
}
