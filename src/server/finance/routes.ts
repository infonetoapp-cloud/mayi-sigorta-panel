import type { Context, Hono } from 'hono';
import { z } from 'zod';
import { authenticateOperationalRequest } from '../auth/operational-request';
import type { AppDependencies, Env } from '../index';
import { parseCsrfConfig } from '../config';
import { verifyCsrfMutationGuard } from '../security/csrf';
import { AuthHttpError } from '../auth/routes';
import { readCommandJson } from '../security/command-json';
import { listPolicies } from '../policies/service';
import {
  FinanceError,
  financeActivity,
  financePending,
  financeDetail,
  listFinance,
  writeFinance,
} from './service';
export function registerFinanceRoutes(app: Hono<{ Bindings: Env }>, deps: AppDependencies = {}) {
  const fail = (
    c: Context<{ Bindings: Env }>,
    status: 400 | 401 | 403 | 404 | 409 | 500,
    code: string,
  ) =>
    c.json(
      {
        success: false,
        error: {
          code,
          message:
            code === 'FINANCE_DUPLICATE_RECEIVABLE'
              ? 'Bu poliçe için zaten bir borç kaydı var. Ödemeyi mevcut kayda ekleyin.'
              : status === 409
                ? 'Kayıt değişti veya tutar kalan alacakla uyuşmuyor. Bilgileri yeniden kontrol edin.'
                : status === 400
                  ? 'Tutarı, tarihleri ve seçimleri kontrol edin.'
                  : status === 403
                    ? 'Muhasebe için ayrıca yetki gerekiyor.'
                    : status === 404
                      ? 'Kayıt kullanılamıyor veya bu kayda erişiminiz yok.'
                      : 'İşlem tamamlanamadı. Yeniden deneyin.',
        },
      },
      status,
    );
  function error(c: Context<{ Bindings: Env }>, e: unknown) {
    if (e instanceof AuthHttpError)
      return c.json({ success: false, error: { code: e.code, message: e.message } }, e.status);
    if (e instanceof FinanceError && e.duplicate)
      return c.json(
        {
          success: false,
          error: { code: e.code, duplicate: e.duplicate, message: 'Benzer tahsilat var.' },
        },
        409,
      );
    if (e instanceof FinanceError) return fail(c, e.status, e.code);
    if (e instanceof z.ZodError || e instanceof SyntaxError)
      return fail(c, 400, 'VALIDATION_ERROR');
    return fail(c, 500, 'INTERNAL_ERROR');
  }
  for (const name of ['activity', 'pending'] as const)
    app.get('/api/finance/' + name, async (c) => {
      c.header('Cache-Control', 'private, no-store');
      try {
        const a = await authenticateOperationalRequest(c.req.raw, c.env, deps);
        return c.json({
          success: true,
          data: await (name === 'activity' ? financeActivity : financePending)(
            c.env.DB,
            a.context,
            c.req.query(),
          ),
        });
      } catch (e) {
        return error(c, e);
      }
    });
  for (const name of ['search', 'policy-search'] as const)
    app.post('/api/finance/' + name, async (c) => {
      c.header('Cache-Control', 'private, no-store');
      try {
        const a = await authenticateOperationalRequest(c.req.raw, c.env, deps);
        const csrf = await verifyCsrfMutationGuard(c.req.raw, {
          authenticatedSubject: a.principal.subject,
          secret: parseCsrfConfig(c.env).CSRF_SECRET,
        });
        if (!csrf.allowed) return fail(c, 403, csrf.code);
        const body = z.record(z.string(), z.string()).parse(await readCommandJson(c.req.raw));
        return c.json({
          success: true,
          data:
            name === 'search'
              ? await listFinance(c.env.DB, a.context, body, true)
              : await listPolicies(a.context, c.env.DB, body),
        });
      } catch (e) {
        return error(c, e);
      }
    });
  app.get('/api/finance/receivables', async (c) => {
    c.header('Cache-Control', 'private, no-store');
    try {
      const a = await authenticateOperationalRequest(c.req.raw, c.env, deps);
      return c.json({ success: true, data: await listFinance(c.env.DB, a.context, c.req.query()) });
    } catch (e) {
      return error(c, e);
    }
  });
  app.get('/api/finance/receivables/:id', async (c) => {
    c.header('Cache-Control', 'private, no-store');
    try {
      const a = await authenticateOperationalRequest(c.req.raw, c.env, deps);
      return c.json({
        success: true,
        data: await financeDetail(c.env.DB, a.context, c.req.param('id'), c.req.query()),
      });
    } catch (e) {
      return error(c, e);
    }
  });
  app.post('/api/finance/commands', async (c) => {
    c.header('Cache-Control', 'private, no-store');
    try {
      const a = await authenticateOperationalRequest(c.req.raw, c.env, deps);
      const csrf = await verifyCsrfMutationGuard(c.req.raw, {
        authenticatedSubject: a.principal.subject,
        secret: parseCsrfConfig(c.env).CSRF_SECRET,
      });
      if (!csrf.allowed) return fail(c, 403, csrf.code);
      const key = c.req.header('Idempotency-Key');
      if (!key || !key.trim() || key !== key.trim())
        return fail(c, 400, 'IDEMPOTENCY_KEY_REQUIRED');
      const r = await writeFinance(c.env.DB, a.context, await readCommandJson(c.req.raw), key);
      return c.json({ success: true, ...r });
    } catch (e) {
      return error(c, e);
    }
  });
}
