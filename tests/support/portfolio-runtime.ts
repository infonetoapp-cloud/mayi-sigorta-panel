import miniflare from 'miniflare';
import { build } from 'esbuild';
import type { customerCoverageFixture } from './customer-coverage-fixture';
import { createOnboardingTemplateGrants } from '../../src/shared/permissions';
type Fixture = Awaited<ReturnType<typeof customerCoverageFixture>>;
export async function actors(f: Fixture) {
  const cookies = [f.member, (await f.session('coverage-b')).cookie];
  for (let i = 2; i < 20; i++) {
    const id = 'scale-' + i;
    await f.seed(id);
    await f.db.batch(
      createOnboardingTemplateGrants('personel').map((g) =>
        f.db
          .prepare(
            'INSERT INTO membership_permissions(id,membership_id,permission_code,scope) VALUES(?,?,?,?)',
          )
          .bind(crypto.randomUUID(), 'membership-' + id, g.permission_code, g.scope),
      ),
    );
    cookies.push((await f.session(id)).cookie);
  }
  return cookies;
}
export async function portfolioRuntime() {
  // Keep Worker and D1 in the same runtime. A Node-to-D1 bridge for each statement
  // would measure test transport overhead instead of the application's request.
  const bundle = await build({
    stdin: {
      contents:
        "import worker from './src/server/worker';export default {fetch(r,e,c){const local=new Request(r);local.headers.delete('host');return worker.fetch(local,e,c)}}",
      resolveDir: process.cwd(),
      loader: 'ts',
    },
    bundle: true,
    format: 'esm',
    platform: 'neutral',
    target: 'es2022',
    write: false,
    external: ['node:*', 'cloudflare:workers'],
  });
  const origin = 'https://panel.mayisigorta.com';
  const runtime = new miniflare.Miniflare(
    miniflare.convertV4MiniflareOptions({
      modules: true,
      script: bundle.outputFiles[0]!.text,
      compatibilityDate: '2026-09-01',
      compatibilityFlags: ['nodejs_compat'],
      d1Databases: { DB: '00000000-0000-0000-0000-000000000027' },
      bindings: {
        APP_ENV: 'test',
        PANEL_ORIGIN: origin,
        DOCUMENTS_ENABLED: 'false',
        CSRF_SECRET: crypto.randomUUID(),
      },
    }),
  );
  return { runtime, origin };
}
