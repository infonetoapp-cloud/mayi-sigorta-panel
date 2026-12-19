import { FinanceError } from '../finance/service';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import { API_PREFIX } from '../../shared/constants';
import type { ClosedTaskInfo } from '../../shared/types';
import { readClosedRenewalTask } from '../tasks/service';
import {
  RENEWAL_ANALYSIS_API,
  renewalAnalysisQuery,
  recoveryFollowupSchema,
  recoveryFollowupRestoreSchema,
} from '../../shared/renewal-analysis';
import { parseLocalSessionConfig } from '../auth/session';
import { SessionVerificationError } from '../auth/errors';
import { createApplicationIdentityResolver, IdentityResolutionError } from '../auth/identity';
import { createLocalSessionVerifier } from '../auth/session';
import type { AppDependencies, Env } from '../index';
import { parseCsrfConfig } from '../config';
import { verifyCsrfMutationGuard } from '../security/csrf';
import { listWonPriceOptions } from '../sales/renewal-won-price';
import {
  RenewalCommandError,
  closeRenewalLost,
  renewalCycleContext,
  closeRenewalWon,
  reopenRenewal,
  voidRenewal,
} from './commands';
import { correctWonRenewal, issueWonRenewalCorrectionGrant } from './won-correction';
import { closeRenewalWonGroup, issueRenewalWonGroupGrant } from './won-group-atomic';
import {
  closeRenewalLostRequestSchema,
  closeRenewalWonGroupSchema,
  closeRenewalWonGroupGrantSchema,
  closeRenewalWonRequestSchema,
  correctWonRenewalSchema,
  createRenewalInteractionSchema,
  previewRenewalWhatsAppSchema,
  openRenewalWhatsAppSchema,
  createRenewalQuoteSchema,
  createRenewalQuoteVersionSchema,
  reopenRenewalSchema,
  sendRenewalQuoteSchema,
  voidRenewalRequestSchema,
  wonRenewalCorrectionGrantSchema,
} from './validation';
import { allocateRenewalPolicyLinks, issueRenewalPolicyLinksGrant } from './policy-links';
import {
  createRenewalInteraction,
  previewRenewalWhatsApp,
  openRenewalWhatsApp,
  createRenewalQuote,
  createRenewalQuoteVersion,
  listRenewalInteractions,
  listCustomerRenewals,
  listRenewalQuotes,
  readRenewalQuoteHistory,
  sendRenewalQuote,
} from './engagement';
import { correctWonPolicyPremium, correctWonPolicyPremiumSchema } from './won-premium-correction';
import { renewalBrowseQuery, browseRenewals, readRenewal } from './browsing';
import {
  planRecoveryFollowup,
  readRecoveryFollowup,
  readRenewalAnalysis,
  restoreRecoveryFollowup,
} from './analysis';
import { GeneralTaskError } from '../tasks/general-commands';
import { SalesError } from '../sales/service';
import { readCommandJson } from '../security/command-json';
import { AuthHttpError } from '../auth/routes';
import { readRenewalConversation, readRenewalTaskContext } from './conversation';
import {
  TaskForbiddenError,
  TaskNotFoundError,
  TaskReplayNotAuthorizedError,
} from '../tasks/errors';

type RenewalRouteEnv = { Bindings: Env };

export function registerRenewalCommandRoutes(
  app: Hono<RenewalRouteEnv>,
  dependencies: AppDependencies = {},
): void {
  const fail = (
    c: Context<RenewalRouteEnv>,
    status: 400 | 401 | 403 | 404 | 409 | 413 | 415 | 500 | 503,
    code: string,
    message: string,
    closedTask?: ClosedTaskInfo,
  ) => {
    c.header('Cache-Control', 'private, no-store');
    return c.json(
      {
        success: false,
        error: closedTask ? { code, message, closedTask } : { code, message },
        timestamp: new Date().toISOString(),
      },
      status,
    );
  };

  async function authenticateAndResolve(
    c: Context<RenewalRouteEnv>,
    expectedAssurance?: 'NORMAL' | 'SECURE',
  ) {
    if (!c.env.DB) return { error: fail(c, 503, 'SERVICE_UNAVAILABLE', 'Hizmet kullanılamıyor.') };
    let accessConfig;
    try {
      accessConfig = parseLocalSessionConfig(c.env);
    } catch {
      return { error: fail(c, 503, 'SERVICE_UNAVAILABLE', 'Hizmet kullanılamıyor.') };
    }
    let principal;
    try {
      const verifier = dependencies.createSessionVerifier
        ? dependencies.createSessionVerifier(accessConfig)
        : createLocalSessionVerifier({ config: accessConfig });
      principal = await verifier.verify(c.req.raw, expectedAssurance);
    } catch (error) {
      const unavailable =
        error instanceof SessionVerificationError && error.code === 'CONFIGURATION_ERROR';
      return {
        error: fail(
          c,
          unavailable ? 503 : 401,
          unavailable ? 'SERVICE_UNAVAILABLE' : 'UNAUTHORIZED',
          unavailable ? 'Hizmet kullanılamıyor.' : 'Kimlik doğrulanamadı.',
        ),
      };
    }
    try {
      const resolver = dependencies.createResolver
        ? dependencies.createResolver(c.env.DB)
        : createApplicationIdentityResolver(c.env.DB);
      return { principal, context: await resolver.resolve(principal) };
    } catch (error) {
      const unavailable =
        error instanceof IdentityResolutionError &&
        ['DATABASE_ERROR', 'CORRUPT_IDENTITY_DATA', 'CORRUPT_MEMBERSHIP_DATA'].includes(error.code);
      return {
        error: fail(
          c,
          unavailable ? 503 : 403,
          unavailable ? 'SERVICE_UNAVAILABLE' : 'FORBIDDEN',
          unavailable ? 'Hizmet kullanılamıyor.' : 'Erişim reddedildi.',
        ),
      };
    }
  }

  async function secureMutationKey(
    c: Context<RenewalRouteEnv>,
    subject: string,
  ): Promise<string | null> {
    try {
      const result = await verifyCsrfMutationGuard(c.req.raw, {
        authenticatedSubject: subject,
        secret: parseCsrfConfig(c.env).CSRF_SECRET,
      });
      if (!result.allowed) return null;
      const key = c.req.header('Idempotency-Key');
      if (!key || key !== key.trim() || key.length > 128) return null;
      return key;
    } catch {
      return null;
    }
  }

  app.post(`${API_PREFIX}/renewals/:id/close-lost`, async (c) => {
    const authenticated = await authenticateAndResolve(c);
    if ('error' in authenticated) return authenticated.error;

    let csrfSecret: string;
    try {
      csrfSecret = parseCsrfConfig(c.env).CSRF_SECRET;
    } catch {
      return fail(c, 503, 'SERVICE_UNAVAILABLE', 'Hizmet kullanılamıyor.');
    }
    const csrf = await verifyCsrfMutationGuard(c.req.raw, {
      authenticatedSubject: authenticated.principal.subject,
      secret: csrfSecret,
    });
    if (!csrf.allowed) return fail(c, 403, csrf.code, csrf.message);

    const idempotencyKey = c.req.header('Idempotency-Key');
    if (!idempotencyKey || !/^[A-Za-z0-9_.:-]{1,128}$/.test(idempotencyKey)) {
      return fail(c, 400, 'IDEMPOTENCY_KEY_REQUIRED', 'İşlem anahtarı geçersiz.');
    }
    const renewalId = c.req.param('id');
    if (!renewalId || renewalId !== renewalId.trim() || renewalId.length > 128) {
      return fail(c, 400, 'VALIDATION_ERROR', 'Geçersiz istek.');
    }

    let raw: unknown;
    try {
      raw = await c.req.json();
      closeRenewalLostRequestSchema.parse(raw);
    } catch (error) {
      if (error instanceof z.ZodError || error instanceof SyntaxError) {
        return fail(c, 400, 'VALIDATION_ERROR', 'Geçersiz istek.');
      }
      return fail(c, 400, 'VALIDATION_ERROR', 'Geçersiz istek.');
    }

    try {
      const result = await closeRenewalLost(
        authenticated.context,
        c.env.DB,
        renewalId,
        raw,
        idempotencyKey,
      );
      c.header('Cache-Control', 'private, no-store');
      return c.json(
        {
          success: true,
          data: result.data,
          replayed: result.replayed,
          timestamp: new Date().toISOString(),
        },
        200,
      );
    } catch (error) {
      if (error instanceof RenewalCommandError) {
        const message =
          error.status === 404
            ? 'Kayıt bulunamadı.'
            : error.status === 403
              ? 'Erişim reddedildi.'
              : error.status === 409
                ? 'Kayıt güncel değil veya işlem çakıştı.'
                : 'Geçersiz istek.';
        return fail(c, error.status, error.code, message);
      }
      if (error instanceof z.ZodError) return fail(c, 400, 'VALIDATION_ERROR', 'Geçersiz istek.');
      return fail(c, 500, 'INTERNAL_ERROR', 'Beklenmeyen hata.');
    }
  });

  app.post(`${API_PREFIX}/renewals/:id/close-won`, async (c) => {
    const authenticated = await authenticateAndResolve(c);
    if ('error' in authenticated) return authenticated.error;

    let csrfSecret: string;
    try {
      csrfSecret = parseCsrfConfig(c.env).CSRF_SECRET;
    } catch {
      return fail(c, 503, 'SERVICE_UNAVAILABLE', 'Hizmet kullanılamıyor.');
    }
    const csrf = await verifyCsrfMutationGuard(c.req.raw, {
      authenticatedSubject: authenticated.principal.subject,
      secret: csrfSecret,
    });
    if (!csrf.allowed) return fail(c, 403, csrf.code, csrf.message);

    const idempotencyKey = c.req.header('Idempotency-Key');
    if (!idempotencyKey || !/^[A-Za-z0-9_.:-]{1,128}$/.test(idempotencyKey)) {
      return fail(c, 400, 'IDEMPOTENCY_KEY_REQUIRED', 'İşlem anahtarı geçersiz.');
    }
    const renewalId = c.req.param('id');
    if (!renewalId || renewalId !== renewalId.trim() || renewalId.length > 128) {
      return fail(c, 400, 'VALIDATION_ERROR', 'Geçersiz istek.');
    }
    let raw: unknown;
    try {
      raw = await c.req.json();
      closeRenewalWonRequestSchema.parse(raw);
    } catch {
      return fail(c, 400, 'VALIDATION_ERROR', 'Geçersiz istek.');
    }
    try {
      const result = await closeRenewalWon(
        authenticated.context,
        c.env.DB,
        renewalId,
        raw,
        idempotencyKey,
      );
      c.header('Cache-Control', 'private, no-store');
      return c.json(
        {
          success: true,
          data: result.data,
          replayed: result.replayed,
          timestamp: new Date().toISOString(),
        },
        result.replayed ? 200 : result.status,
      );
    } catch (error) {
      if (error instanceof FinanceError)
        return fail(
          c,
          error.status,
          error.code,
          'Borç ve ilk ödeme kaydedilemedi. Tutarı ve yetkinizi kontrol edin.',
        );
      if (error instanceof RenewalCommandError) {
        const message =
          error.status === 404
            ? 'Kayıt bulunamadı.'
            : error.status === 403
              ? 'Erişim reddedildi.'
              : error.status === 409
                ? 'Kayıt güncel değil veya işlem çakıştı.'
                : 'Geçersiz istek.';
        return fail(c, error.status, error.code, message);
      }
      if (error instanceof z.ZodError) return fail(c, 400, 'VALIDATION_ERROR', 'Geçersiz istek.');
      return fail(c, 500, 'INTERNAL_ERROR', 'Beklenmeyen hata.');
    }
  });

  app.post(`${API_PREFIX}/renewals/:id/void`, async (c) => {
    const authenticated = await authenticateAndResolve(c);
    if ('error' in authenticated) return authenticated.error;

    let csrfSecret: string;
    try {
      csrfSecret = parseCsrfConfig(c.env).CSRF_SECRET;
    } catch {
      return fail(c, 503, 'SERVICE_UNAVAILABLE', 'Hizmet kullanılamıyor.');
    }
    const csrf = await verifyCsrfMutationGuard(c.req.raw, {
      authenticatedSubject: authenticated.principal.subject,
      secret: csrfSecret,
    });
    if (!csrf.allowed) return fail(c, 403, csrf.code, csrf.message);

    const idempotencyKey = c.req.header('Idempotency-Key');
    if (!idempotencyKey || !/^[A-Za-z0-9_.:-]{1,128}$/.test(idempotencyKey)) {
      return fail(c, 400, 'IDEMPOTENCY_KEY_REQUIRED', 'İşlem anahtarı geçersiz.');
    }
    const renewalId = c.req.param('id');
    if (!renewalId || renewalId !== renewalId.trim() || renewalId.length > 128) {
      return fail(c, 400, 'VALIDATION_ERROR', 'Geçersiz istek.');
    }

    let raw: unknown;
    try {
      raw = await c.req.json();
      voidRenewalRequestSchema.parse(raw);
    } catch (error) {
      if (error instanceof z.ZodError || error instanceof SyntaxError) {
        return fail(c, 400, 'VALIDATION_ERROR', 'Geçersiz istek.');
      }
      return fail(c, 400, 'VALIDATION_ERROR', 'Geçersiz istek.');
    }

    try {
      const result = await voidRenewal(
        authenticated.context,
        c.env.DB,
        renewalId,
        raw,
        idempotencyKey,
      );
      c.header('Cache-Control', 'private, no-store');
      return c.json(
        {
          success: true,
          data: result.data,
          replayed: result.replayed,
          timestamp: new Date().toISOString(),
        },
        200,
      );
    } catch (error) {
      if (error instanceof RenewalCommandError) {
        const message =
          error.status === 404
            ? 'Kayıt bulunamadı.'
            : error.status === 403
              ? 'Erişim reddedildi.'
              : error.status === 409
                ? 'Kayıt güncel değil veya işlem çakıştı.'
                : 'Geçersiz istek.';
        return fail(c, error.status, error.code, message);
      }
      if (error instanceof z.ZodError) return fail(c, 400, 'VALIDATION_ERROR', 'Geçersiz istek.');
      return fail(c, 500, 'INTERNAL_ERROR', 'Beklenmeyen hata.');
    }
  });

  app.post('/secure/api/renewals/policy-links/grants', async (c) => {
    const authenticated = await authenticateAndResolve(c, 'SECURE');
    if ('error' in authenticated) return authenticated.error;
    if (authenticated.context.assurance !== 'SECURE') {
      return fail(c, 403, 'FORBIDDEN', 'Secure doğrulama zorunludur.');
    }
    c.header('Cache-Control', 'private, no-store');
    const key = await secureMutationKey(c, authenticated.principal.subject);
    if (!key)
      return fail(c, 403, 'FORBIDDEN', 'İşlem doğrulanamadı. Sayfayı yenileyip tekrar deneyin.');
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      return fail(
        c,
        400,
        'VALIDATION_ERROR',
        'Gönderilen bilgiler okunamadı. Formu kontrol edip tekrar deneyin.',
      );
    }
    try {
      const result = await issueRenewalPolicyLinksGrant(
        authenticated.context,
        c.env.DB,
        raw,
        key,
        parseCsrfConfig(c.env).CSRF_SECRET,
      );
      return c.json(
        {
          success: true,
          data: result.data,
          replayed: result.replayed,
          timestamp: new Date().toISOString(),
        },
        result.replayed ? 200 : 201,
      );
    } catch (error) {
      if (error instanceof RenewalCommandError) {
        const message =
          error.status === 403
            ? 'Erişim reddedildi.'
            : error.status === 404
              ? 'Kayıt bulunamadı.'
              : error.status === 409
                ? 'İşlem çakıştı; kayıtları yeniden yükleyin.'
                : 'Geçersiz istek.';
        return fail(c, error.status, error.code, message);
      }
      if (error instanceof z.ZodError) return fail(c, 400, 'VALIDATION_ERROR', 'Geçersiz istek.');
      return fail(c, 500, 'INTERNAL_ERROR', 'Beklenmeyen hata.');
    }
  });

  app.post('/secure/api/renewals/won-group/grants', async (c) => {
    const authenticated = await authenticateAndResolve(c, 'SECURE');
    if ('error' in authenticated) return authenticated.error;
    if (authenticated.context.assurance !== 'SECURE') {
      return fail(c, 403, 'FORBIDDEN', 'Secure doğrulama zorunludur.');
    }
    c.header('Cache-Control', 'private, no-store');
    const key = await secureMutationKey(c, authenticated.principal.subject);
    if (!key)
      return fail(c, 403, 'FORBIDDEN', 'İşlem doğrulanamadı. Sayfayı yenileyip tekrar deneyin.');
    let raw: unknown;
    try {
      raw = await c.req.json();
      closeRenewalWonGroupGrantSchema.parse(raw);
    } catch {
      return fail(c, 400, 'VALIDATION_ERROR', 'Geçersiz istek.');
    }
    try {
      const result = await issueRenewalWonGroupGrant(
        authenticated.context,
        c.env.DB,
        raw,
        key,
        parseCsrfConfig(c.env).CSRF_SECRET,
      );
      return c.json(
        {
          success: true,
          data: result.data,
          replayed: result.replayed,
          timestamp: new Date().toISOString(),
        },
        result.replayed ? 200 : 201,
      );
    } catch (error) {
      if (error instanceof RenewalCommandError) {
        return fail(
          c,
          error.status,
          error.code,
          error.status === 403 ? 'Erişim reddedildi.' : 'İşlem çakıştı.',
        );
      }
      if (error instanceof z.ZodError) return fail(c, 400, 'VALIDATION_ERROR', 'Geçersiz istek.');
      return fail(c, 500, 'INTERNAL_ERROR', 'Beklenmeyen hata.');
    }
  });

  app.post('/secure/api/renewals/won-group', async (c) => {
    const authenticated = await authenticateAndResolve(c, 'SECURE');
    if ('error' in authenticated) return authenticated.error;
    if (authenticated.context.assurance !== 'SECURE') {
      return fail(c, 403, 'FORBIDDEN', 'Secure doğrulama zorunludur.');
    }
    c.header('Cache-Control', 'private, no-store');
    const key = await secureMutationKey(c, authenticated.principal.subject);
    if (!key)
      return fail(c, 403, 'FORBIDDEN', 'İşlem doğrulanamadı. Sayfayı yenileyip tekrar deneyin.');
    let raw: unknown;
    try {
      raw = await c.req.json();
      closeRenewalWonGroupSchema.parse(raw);
    } catch {
      return fail(c, 400, 'VALIDATION_ERROR', 'Geçersiz istek.');
    }
    try {
      const result = await closeRenewalWonGroup(authenticated.context, c.env.DB, raw, key);
      return c.json(
        {
          success: true,
          data: result.data,
          replayed: result.replayed,
          timestamp: new Date().toISOString(),
        },
        result.replayed ? 200 : result.status,
      );
    } catch (error) {
      if (error instanceof RenewalCommandError) {
        return fail(
          c,
          error.status,
          error.code,
          error.status === 403 ? 'Erişim reddedildi.' : 'İşlem çakıştı.',
        );
      }
      if (error instanceof z.ZodError) return fail(c, 400, 'VALIDATION_ERROR', 'Geçersiz istek.');
      return fail(c, 500, 'INTERNAL_ERROR', 'Beklenmeyen hata.');
    }
  });

  app.post('/secure/api/renewals/policy-links', async (c) => {
    const authenticated = await authenticateAndResolve(c, 'SECURE');
    if ('error' in authenticated) return authenticated.error;
    if (authenticated.context.assurance !== 'SECURE') {
      return fail(c, 403, 'FORBIDDEN', 'Secure doğrulama zorunludur.');
    }
    c.header('Cache-Control', 'private, no-store');
    const key = await secureMutationKey(c, authenticated.principal.subject);
    if (!key)
      return fail(c, 403, 'FORBIDDEN', 'İşlem doğrulanamadı. Sayfayı yenileyip tekrar deneyin.');
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      return fail(
        c,
        400,
        'VALIDATION_ERROR',
        'Gönderilen bilgiler okunamadı. Formu kontrol edip tekrar deneyin.',
      );
    }
    try {
      const result = await allocateRenewalPolicyLinks(authenticated.context, c.env.DB, raw, key);
      return c.json(
        {
          success: true,
          data: result.data,
          replayed: result.replayed,
          timestamp: new Date().toISOString(),
        },
        result.replayed ? 200 : result.status,
      );
    } catch (error) {
      if (error instanceof RenewalCommandError) {
        const message =
          error.status === 403
            ? 'Erişim reddedildi.'
            : error.status === 404
              ? 'Kayıt bulunamadı.'
              : error.status === 409
                ? 'İşlem çakıştı; kayıtları yeniden yükleyin.'
                : 'Geçersiz istek.';
        return fail(c, error.status, error.code, message);
      }
      if (error instanceof z.ZodError) return fail(c, 400, 'VALIDATION_ERROR', 'Geçersiz istek.');
      return fail(c, 500, 'INTERNAL_ERROR', 'Beklenmeyen hata.');
    }
  });

  app.post('/secure/api/policies/:id/correct-won-premium', async (c) => {
    const authenticated = await authenticateAndResolve(c, 'SECURE');
    if ('error' in authenticated) return authenticated.error;
    if (authenticated.context.assurance !== 'SECURE') {
      return fail(c, 403, 'FORBIDDEN', 'Secure doğrulama zorunludur.');
    }
    c.header('Cache-Control', 'private, no-store');
    const key = await secureMutationKey(c, authenticated.principal.subject);
    if (!key)
      return fail(c, 403, 'FORBIDDEN', 'İşlem doğrulanamadı. Sayfayı yenileyip tekrar deneyin.');
    const policyId = c.req.param('id');
    if (!policyId || policyId !== policyId.trim() || policyId.length > 128) {
      return fail(c, 400, 'VALIDATION_ERROR', 'Geçersiz istek.');
    }
    let raw: unknown;
    try {
      raw = await c.req.json();
      correctWonPolicyPremiumSchema.parse(raw);
    } catch {
      return fail(c, 400, 'VALIDATION_ERROR', 'Geçersiz istek.');
    }
    try {
      const result = await correctWonPolicyPremium(
        authenticated.context,
        c.env.DB,
        policyId,
        raw,
        key,
      );
      return c.json(
        {
          success: true,
          data: result.data,
          replayed: result.replayed,
          timestamp: new Date().toISOString(),
        },
        result.status,
      );
    } catch (error) {
      if (error instanceof RenewalCommandError) {
        const message =
          error.status === 403
            ? 'Erişim reddedildi.'
            : error.status === 404
              ? 'Kayıt bulunamadı.'
              : error.status === 409
                ? 'İşlem çakıştı; kayıtları yeniden yükleyin.'
                : 'Geçersiz istek.';
        return fail(c, error.status, error.code, message);
      }
      if (error instanceof z.ZodError) return fail(c, 400, 'VALIDATION_ERROR', 'Geçersiz istek.');
      return fail(c, 500, 'INTERNAL_ERROR', 'Beklenmeyen hata.');
    }
  });

  app.post('/secure/api/renewals/:id/won-correction-grants', async (c) => {
    const authenticated = await authenticateAndResolve(c, 'SECURE');
    if ('error' in authenticated) return authenticated.error;
    if (authenticated.context.assurance !== 'SECURE') {
      return fail(c, 403, 'FORBIDDEN', 'Secure doğrulama zorunludur.');
    }
    c.header('Cache-Control', 'private, no-store');
    const key = await secureMutationKey(c, authenticated.principal.subject);
    if (!key)
      return fail(c, 403, 'FORBIDDEN', 'İşlem doğrulanamadı. Sayfayı yenileyip tekrar deneyin.');
    let raw: unknown;
    try {
      raw = await c.req.json();
      wonRenewalCorrectionGrantSchema.parse(raw);
    } catch {
      return fail(c, 400, 'VALIDATION_ERROR', 'Geçersiz istek.');
    }
    const renewalId = c.req.param('id');
    if (!renewalId || renewalId !== renewalId.trim() || renewalId.length > 128) {
      return fail(c, 400, 'VALIDATION_ERROR', 'Geçersiz istek.');
    }
    try {
      const result = await issueWonRenewalCorrectionGrant(
        authenticated.context,
        c.env.DB,
        renewalId,
        raw,
        key,
        parseCsrfConfig(c.env).CSRF_SECRET,
      );
      const { replayed, ...data } = result;
      return c.json(
        {
          success: true,
          data,
          replayed,
          timestamp: new Date().toISOString(),
        },
        replayed ? 200 : 201,
      );
    } catch (error) {
      if (error instanceof RenewalCommandError) {
        return fail(
          c,
          error.status,
          error.code,
          error.status === 403 ? 'Erişim reddedildi.' : 'İşlem çakıştı.',
        );
      }
      if (error instanceof z.ZodError) return fail(c, 400, 'VALIDATION_ERROR', 'Geçersiz istek.');
      return fail(c, 500, 'INTERNAL_ERROR', 'Beklenmeyen hata.');
    }
  });

  app.post('/secure/api/renewals/:id/correct-won', async (c) => {
    const authenticated = await authenticateAndResolve(c, 'SECURE');
    if ('error' in authenticated) return authenticated.error;
    if (authenticated.context.assurance !== 'SECURE') {
      return fail(c, 403, 'FORBIDDEN', 'Secure doğrulama zorunludur.');
    }
    c.header('Cache-Control', 'private, no-store');
    const key = await secureMutationKey(c, authenticated.principal.subject);
    if (!key)
      return fail(c, 403, 'FORBIDDEN', 'İşlem doğrulanamadı. Sayfayı yenileyip tekrar deneyin.');
    let raw: unknown;
    try {
      raw = await c.req.json();
      correctWonRenewalSchema.parse(raw);
    } catch {
      return fail(c, 400, 'VALIDATION_ERROR', 'Geçersiz istek.');
    }
    const renewalId = c.req.param('id');
    if (!renewalId || renewalId !== renewalId.trim() || renewalId.length > 128) {
      return fail(c, 400, 'VALIDATION_ERROR', 'Geçersiz istek.');
    }
    try {
      const result = await correctWonRenewal(authenticated.context, c.env.DB, renewalId, raw, key);
      return c.json(
        {
          success: true,
          data: result.data,
          replayed: result.replayed,
          timestamp: new Date().toISOString(),
        },
        200,
      );
    } catch (error) {
      if (error instanceof RenewalCommandError) {
        return fail(
          c,
          error.status,
          error.code,
          error.status === 403 ? 'Erişim reddedildi.' : 'İşlem çakıştı.',
        );
      }
      if (error instanceof z.ZodError) return fail(c, 400, 'VALIDATION_ERROR', 'Geçersiz istek.');
      return fail(c, 500, 'INTERNAL_ERROR', 'Beklenmeyen hata.');
    }
  });

  app.post(`${API_PREFIX}/renewals/:id/reopen`, async (c) => {
    const authenticated = await authenticateAndResolve(c);
    if ('error' in authenticated) return authenticated.error;

    let csrfSecret: string;
    try {
      csrfSecret = parseCsrfConfig(c.env).CSRF_SECRET;
    } catch {
      return fail(c, 503, 'SERVICE_UNAVAILABLE', 'Hizmet kullanılamıyor.');
    }
    const csrf = await verifyCsrfMutationGuard(c.req.raw, {
      authenticatedSubject: authenticated.principal.subject,
      secret: csrfSecret,
    });
    if (!csrf.allowed) return fail(c, 403, csrf.code, csrf.message);

    const idempotencyKey = c.req.header('Idempotency-Key');
    if (!idempotencyKey || !/^[A-Za-z0-9_.:-]{1,128}$/.test(idempotencyKey)) {
      return fail(c, 400, 'IDEMPOTENCY_KEY_REQUIRED', 'İşlem anahtarı geçersiz.');
    }
    const renewalId = c.req.param('id');
    if (!renewalId || renewalId !== renewalId.trim() || renewalId.length > 128) {
      return fail(c, 400, 'VALIDATION_ERROR', 'Geçersiz istek.');
    }

    let raw: unknown;
    try {
      raw = await c.req.json();
      reopenRenewalSchema.parse(raw);
    } catch (error) {
      if (error instanceof z.ZodError || error instanceof SyntaxError) {
        return fail(c, 400, 'VALIDATION_ERROR', 'Geçersiz istek.');
      }
      return fail(c, 400, 'VALIDATION_ERROR', 'Geçersiz istek.');
    }

    try {
      const result = await reopenRenewal(
        authenticated.context,
        c.env.DB,
        renewalId,
        raw,
        idempotencyKey,
      );
      c.header('Cache-Control', 'private, no-store');
      return c.json(
        {
          success: true,
          data: result.data,
          replayed: result.replayed,
          timestamp: new Date().toISOString(),
        },
        200,
      );
    } catch (error) {
      if (error instanceof RenewalCommandError) {
        const message =
          error.code === 'SALES_CYCLE_REOPEN_REQUIRED'
            ? 'Sonraki dönem takibini kontrol edip geri alma işlemini onaylayın.'
            : error.code === 'SALES_CYCLE_SUCCESSOR_UNAVAILABLE'
              ? 'Sonraki dönem takibi ilerlemiş veya başka bir çalışana ait. Yenileme yeniden açılamadı.'
              : error.status === 404
                ? 'Kayıt bulunamadı.'
                : error.status === 403
                  ? 'Erişim reddedildi.'
                  : error.status === 409
                    ? 'Kayıt güncel değil veya işlem çakıştı.'
                    : 'Geçersiz istek.';
        return fail(c, error.status, error.code, message);
      }
      if (error instanceof z.ZodError) return fail(c, 400, 'VALIDATION_ERROR', 'Geçersiz istek.');
      return fail(c, 500, 'INTERNAL_ERROR', 'Beklenmeyen hata.');
    }
  });

  app.get(`${API_PREFIX}/renewals/:id/quotes/:quoteId/history`, async (c) => {
    c.header('Cache-Control', 'private, no-store');
    const authenticated = await authenticateAndResolve(c);
    if ('error' in authenticated) return authenticated.error;
    try {
      for (const id of [c.req.param('id'), c.req.param('quoteId')])
        if (!id || id !== id.trim() || id.length > 128)
          return fail(c, 400, 'VALIDATION_ERROR', 'Geçersiz istek.');
      const data = await readRenewalQuoteHistory(
        authenticated.context,
        c.env.DB,
        c.req.param('id'),
        c.req.param('quoteId'),
        c.req.query(),
      );
      return c.json({ success: true, data });
    } catch (error) {
      if (error instanceof z.ZodError) return fail(c, 400, 'VALIDATION_ERROR', 'Geçersiz istek.');
      if (error instanceof RenewalCommandError)
        return fail(
          c,
          error.status,
          error.code,
          error.status === 400
            ? 'Liste bağlantısı değişmiş. İlk sayfadan başlayın.'
            : 'Kayıt kullanılamıyor.',
        );
      return fail(c, 500, 'INTERNAL_ERROR', 'Beklenmeyen hata.');
    }
  });
  app.get(`${API_PREFIX}/renewals/:id/quotes`, async (c) => {
    c.header('Cache-Control', 'private, no-store');
    const authenticated = await authenticateAndResolve(c);
    if ('error' in authenticated) return authenticated.error;
    const renewalId = c.req.param('id');
    if (!renewalId || renewalId !== renewalId.trim() || renewalId.length > 128)
      return fail(c, 400, 'VALIDATION_ERROR', 'Geçersiz istek.');
    try {
      const result = await listRenewalQuotes(
        authenticated.context,
        c.env.DB,
        renewalId,
        c.req.query(),
      );
      c.header('Cache-Control', 'private, no-store');
      return c.json({ success: true, data: result, timestamp: new Date().toISOString() }, 200);
    } catch (error) {
      if (error instanceof z.ZodError) return fail(c, 400, 'VALIDATION_ERROR', 'Geçersiz istek.');
      if (error instanceof RenewalCommandError)
        return fail(
          c,
          error.status,
          error.code,
          error.status === 400
            ? 'Liste bağlantısı değişmiş. İlk sayfadan başlayın.'
            : error.status === 403
              ? 'Erişim reddedildi.'
              : 'Kayıt bulunamadı.',
        );
      return fail(c, 500, 'INTERNAL_ERROR', 'Beklenmeyen hata.');
    }
  });

  app.post(`${API_PREFIX}/renewals/:id/quotes`, async (c) => {
    const authenticated = await authenticateAndResolve(c);
    if ('error' in authenticated) return authenticated.error;
    const renewalId = c.req.param('id');
    if (!renewalId || !/^[A-Za-z0-9_.:-]{1,128}$/.test(renewalId))
      return fail(c, 400, 'VALIDATION_ERROR', 'Geçersiz istek.');
    const key = await secureMutationKey(c, authenticated.principal.subject);
    if (!key) return fail(c, 403, 'CSRF_OR_IDEMPOTENCY_INVALID', 'İstek doğrulanamadı.');
    let raw: unknown;
    try {
      raw = await c.req.json();
      createRenewalQuoteSchema.parse(raw);
    } catch {
      return fail(c, 400, 'VALIDATION_ERROR', 'Geçersiz istek.');
    }
    try {
      const result = await createRenewalQuote(authenticated.context, c.env.DB, renewalId, raw, key);
      c.header('Cache-Control', 'private, no-store');
      return c.json(
        {
          success: true,
          data: result.data,
          replayed: result.replayed,
          timestamp: new Date().toISOString(),
        },
        result.replayed ? 200 : result.status,
      );
    } catch (error) {
      if (error instanceof RenewalCommandError) {
        const message =
          error.status === 403
            ? 'Erişim reddedildi.'
            : error.status === 404
              ? 'Kayıt bulunamadı.'
              : 'İşlem çakıştı.';
        return fail(c, error.status, error.code, message);
      }
      return fail(c, 500, 'INTERNAL_ERROR', 'Beklenmeyen hata.');
    }
  });

  app.post(`${API_PREFIX}/renewals/:id/quotes/:quoteId/versions`, async (c) => {
    const authenticated = await authenticateAndResolve(c);
    if ('error' in authenticated) return authenticated.error;
    const renewalId = c.req.param('id');
    const quoteId = c.req.param('quoteId');
    if (
      !renewalId ||
      !/^[A-Za-z0-9_.:-]{1,128}$/.test(renewalId) ||
      !quoteId ||
      !/^[A-Za-z0-9_.:-]{1,128}$/.test(quoteId)
    )
      return fail(c, 400, 'VALIDATION_ERROR', 'Geçersiz istek.');
    const key = await secureMutationKey(c, authenticated.principal.subject);
    if (!key) return fail(c, 403, 'CSRF_OR_IDEMPOTENCY_INVALID', 'İstek doğrulanamadı.');
    let raw: unknown;
    try {
      raw = await c.req.json();
      createRenewalQuoteVersionSchema.parse(raw);
    } catch {
      return fail(c, 400, 'VALIDATION_ERROR', 'Geçersiz istek.');
    }
    try {
      const result = await createRenewalQuoteVersion(
        authenticated.context,
        c.env.DB,
        renewalId,
        quoteId,
        raw,
        key,
      );
      c.header('Cache-Control', 'private, no-store');
      return c.json(
        {
          success: true,
          data: result.data,
          replayed: result.replayed,
          timestamp: new Date().toISOString(),
        },
        result.replayed ? 200 : result.status,
      );
    } catch (error) {
      if (error instanceof RenewalCommandError) {
        const message =
          error.status === 403
            ? 'Erişim reddedildi.'
            : error.status === 404
              ? 'Kayıt bulunamadı.'
              : 'İşlem çakıştı.';
        return fail(c, error.status, error.code, message);
      }
      return fail(c, 500, 'INTERNAL_ERROR', 'Beklenmeyen hata.');
    }
  });

  app.post(`${API_PREFIX}/renewals/:id/quotes/:quoteId/send`, async (c) => {
    const authenticated = await authenticateAndResolve(c);
    if ('error' in authenticated) return authenticated.error;
    const renewalId = c.req.param('id');
    const quoteId = c.req.param('quoteId');
    if (
      !renewalId ||
      !/^[A-Za-z0-9_.:-]{1,128}$/.test(renewalId) ||
      !quoteId ||
      !/^[A-Za-z0-9_.:-]{1,128}$/.test(quoteId)
    )
      return fail(c, 400, 'VALIDATION_ERROR', 'Geçersiz istek.');
    const key = await secureMutationKey(c, authenticated.principal.subject);
    if (!key) return fail(c, 403, 'CSRF_OR_IDEMPOTENCY_INVALID', 'İstek doğrulanamadı.');
    let raw: unknown;
    try {
      raw = await c.req.json();
      sendRenewalQuoteSchema.parse(raw);
    } catch {
      return fail(c, 400, 'VALIDATION_ERROR', 'Geçersiz istek.');
    }
    try {
      const result = await sendRenewalQuote(
        authenticated.context,
        c.env.DB,
        renewalId,
        quoteId,
        raw,
        key,
      );
      c.header('Cache-Control', 'private, no-store');
      return c.json(
        {
          success: true,
          data: result.data,
          replayed: result.replayed,
          timestamp: new Date().toISOString(),
        },
        result.replayed ? 200 : result.status,
      );
    } catch (error) {
      if (error instanceof RenewalCommandError) {
        const message =
          error.status === 403
            ? 'Erişim reddedildi.'
            : error.status === 404
              ? 'Kayıt bulunamadı.'
              : 'İşlem çakıştı.';
        return fail(c, error.status, error.code, message);
      }
      return fail(c, 500, 'INTERNAL_ERROR', 'Beklenmeyen hata.');
    }
  });

  const whatsAppFailure = (c: Context<RenewalRouteEnv>, error: unknown) => {
    if (error instanceof z.ZodError) return fail(c, 400, 'VALIDATION_ERROR', 'Geçersiz istek.');
    if (error instanceof RenewalCommandError) {
      const message = ['WHATSAPP_PHONE_REQUIRED', 'WHATSAPP_PHONE_INVALID'].includes(error.code)
        ? 'Telefon eksik veya geçersiz. Müşteri/şirket yetkilisinin iletişim bilgisini tamamlayın.'
        : error.code === 'COMPANY_CONTACT_REQUIRED'
          ? 'Şirket iletişim kişisini seçin.'
          : error.status === 403
            ? 'Erişim reddedildi.'
            : error.status === 404
              ? 'Kayıt bulunamadı.'
              : 'Kayıt değişti. Önizlemeyi yenileyin.';
      return fail(c, error.status, error.code, message);
    }
    return fail(c, 500, 'INTERNAL_ERROR', 'Beklenmeyen hata.');
  };

  app.get(`${API_PREFIX}/renewals/:id/whatsapp-preview`, async (c) => {
    const authenticated = await authenticateAndResolve(c);
    if ('error' in authenticated) return authenticated.error;
    const renewalId = c.req.param('id');
    if (!renewalId || !/^[A-Za-z0-9_.:-]{1,128}$/.test(renewalId))
      return fail(c, 400, 'VALIDATION_ERROR', 'Geçersiz istek.');
    try {
      const query = c.req.queries();
      if (
        Object.keys(query).some((key) => key !== 'companyContactId') ||
        (query.companyContactId && query.companyContactId.length !== 1)
      )
        return fail(c, 400, 'VALIDATION_ERROR', 'Geçersiz istek.');
      const input = previewRenewalWhatsAppSchema.parse({
        companyContactId: query.companyContactId?.[0] ?? null,
      });
      const data = await previewRenewalWhatsApp(authenticated.context, c.env.DB, renewalId, input);
      c.header('Cache-Control', 'private, no-store');
      return c.json({ success: true, data, timestamp: new Date().toISOString() }, 200);
    } catch (error) {
      return whatsAppFailure(c, error);
    }
  });

  app.post(`${API_PREFIX}/renewals/:id/whatsapp-open`, async (c) => {
    const authenticated = await authenticateAndResolve(c);
    if ('error' in authenticated) return authenticated.error;
    const renewalId = c.req.param('id');
    if (!renewalId || !/^[A-Za-z0-9_.:-]{1,128}$/.test(renewalId))
      return fail(c, 400, 'VALIDATION_ERROR', 'Geçersiz istek.');
    const key = await secureMutationKey(c, authenticated.principal.subject);
    if (!key) return fail(c, 403, 'CSRF_OR_IDEMPOTENCY_INVALID', 'İstek doğrulanamadı.');
    let input: unknown;
    try {
      input = openRenewalWhatsAppSchema.parse(await c.req.json());
    } catch {
      return fail(c, 400, 'VALIDATION_ERROR', 'Geçersiz istek.');
    }
    try {
      const result = await openRenewalWhatsApp(
        authenticated.context,
        c.env.DB,
        renewalId,
        input,
        key,
      );
      c.header('Cache-Control', 'private, no-store');
      return c.json(
        {
          success: true,
          data: result.data,
          replayed: result.replayed,
          timestamp: new Date().toISOString(),
        },
        result.replayed ? 200 : result.status,
      );
    } catch (error) {
      return whatsAppFailure(c, error);
    }
  });

  app.get(`${API_PREFIX}/renewals`, async (c) => {
    c.header('Cache-Control', 'private, no-store');
    const authenticated = await authenticateAndResolve(c);
    if ('error' in authenticated) return authenticated.error;
    const parsed = renewalBrowseQuery.safeParse(c.req.query());
    if (!parsed.success) return fail(c, 400, 'VALIDATION_ERROR', 'Filtreleri kontrol edin.');
    try {
      return c.json({
        success: true,
        data: await browseRenewals(authenticated.context, c.env.DB, parsed.data),
      });
    } catch (error) {
      if (error instanceof RenewalCommandError)
        return fail(c, error.status, error.code, 'Yenilemeler okunamadı.');
      return fail(c, 500, 'INTERNAL_ERROR', 'Yenilemeler okunamadı.');
    }
  });
  app.get(RENEWAL_ANALYSIS_API, async (c) => {
    c.header('Cache-Control', 'private, no-store');
    const authenticated = await authenticateAndResolve(c);
    if ('error' in authenticated) return authenticated.error;
    const params = new URL(c.req.url).searchParams;
    const parsed = renewalAnalysisQuery.safeParse(Object.fromEntries(params));
    if (!parsed.success || params.size !== new Set(params.keys()).size)
      return fail(c, 400, 'VALIDATION_ERROR', 'Analiz filtrelerini kontrol edin.');
    try {
      return c.json({
        success: true,
        data: await readRenewalAnalysis(authenticated.context, c.env.DB, parsed.data),
      });
    } catch (error) {
      if (error instanceof RenewalCommandError)
        return fail(c, error.status, error.code, 'Yenileme Analizi okunamadı.');
      return fail(c, 500, 'INTERNAL_ERROR', 'Yenileme Analizi okunamadı.');
    }
  });
  app.get(`${RENEWAL_ANALYSIS_API}/followups/:id`, async (c) => {
    c.header('Cache-Control', 'private, no-store');
    const authenticated = await authenticateAndResolve(c);
    if ('error' in authenticated) return authenticated.error;
    const id = z.uuid().safeParse(c.req.param('id'));
    if (!id.success) return fail(c, 400, 'INVALID_OPERATION', 'Takip kaydı doğrulanamadı.');
    try {
      const data = await readRecoveryFollowup(authenticated.context, c.env.DB, id.data);
      return c.json({ success: true, data });
    } catch (error) {
      if (error instanceof RenewalCommandError || error instanceof GeneralTaskError)
        return fail(c, error.status, error.code, 'Takip kaydı doğrulanamadı.');
      return fail(c, 500, 'INTERNAL_ERROR', 'Takip kaydı doğrulanamadı.');
    }
  });
  for (const restore of [false, true])
    app.post(`${RENEWAL_ANALYSIS_API}/followups${restore ? '/restore' : ''}`, async (c) => {
      c.header('Cache-Control', 'private, no-store');
      const authenticated = await authenticateAndResolve(c);
      if ('error' in authenticated) return authenticated.error;
      try {
        const csrf = await verifyCsrfMutationGuard(c.req.raw, {
          authenticatedSubject: authenticated.principal.subject,
          secret: parseCsrfConfig(c.env).CSRF_SECRET,
        });
        if (!csrf.allowed)
          return fail(c, 403, 'FORBIDDEN', 'Takip işlemi için oturum doğrulanamadı.');
        const key = c.req.header('Idempotency-Key');
        if (!key || !/^[A-Za-z0-9_.:-]{1,128}$/.test(key))
          return fail(c, 400, 'INVALID_IDEMPOTENCY_KEY', 'Takip isteği doğrulanamadı.');
        const raw = await readCommandJson(c.req.raw, 8 * 1024);
        if (restore) {
          const input = recoveryFollowupRestoreSchema.safeParse(raw);
          if (!input.success)
            return fail(c, 400, 'VALIDATION_ERROR', 'Takip bilgilerini kontrol edin.');
          const result = await restoreRecoveryFollowup(
            authenticated.context,
            c.env.DB,
            input.data,
            key,
          );
          return c.json({ success: true, ...result }, 200);
        }
        const input = recoveryFollowupSchema.safeParse(raw);
        if (!input.success)
          return fail(c, 400, 'VALIDATION_ERROR', 'Takip bilgilerini kontrol edin.');
        const result = await planRecoveryFollowup(authenticated.context, c.env.DB, input.data, key);
        return c.json({ success: true, ...result }, 201);
      } catch (error) {
        if (
          error instanceof AuthHttpError &&
          (error.status === 400 || error.status === 413 || error.status === 415)
        )
          return fail(c, error.status, error.code, error.message);
        if (
          error instanceof RenewalCommandError ||
          error instanceof SalesError ||
          error instanceof GeneralTaskError
        ) {
          const message =
            error.status === 409
              ? 'Takip durumu değişti. Güncel listeyi kontrol edin.'
              : error.status === 403
                ? 'Bu müşteri için takip işlemi yetkiniz yok.'
                : 'Takip kaydedilemedi.';
          return fail(c, error.status, error.code, message);
        }
        return fail(c, 500, 'INTERNAL_ERROR', 'Takip kaydı doğrulanamadı.');
      }
    });
  app.get(`${API_PREFIX}/renewals/:id/cycle-context`, async (c) => {
    c.header('Cache-Control', 'private, no-store');
    const auth = await authenticateAndResolve(c);
    if ('error' in auth) return auth.error;
    const mode = c.req.query('mode');
    if (mode !== 'close' && mode !== 'reopen')
      return fail(c, 400, 'VALIDATION_ERROR', 'İşlem türü geçersiz.');
    try {
      return c.json({
        success: true,
        data: await renewalCycleContext(auth.context, c.env.DB, c.req.param('id'), mode),
      });
    } catch (error) {
      if (error instanceof RenewalCommandError)
        return fail(c, error.status, error.code, 'Bu yenilemenin takip işlemi doğrulanamadı.');
      return fail(c, 500, 'INTERNAL_ERROR', 'Takip bilgileri okunamadı.');
    }
  });
  app.get(`${API_PREFIX}/renewals/:id/won-price-options`, async (c) => {
    c.header('Cache-Control', 'private, no-store');
    const auth = await authenticateAndResolve(c);
    if ('error' in auth) return auth.error;
    const parsed = z
      .strictObject({ after: z.string().min(1).max(128).optional() })
      .safeParse(c.req.query());
    if (!parsed.success) return fail(c, 400, 'VALIDATION_ERROR', 'Geçersiz istek.');
    try {
      const renewal = await readRenewal(auth.context, c.env.DB, c.req.param('id'));
      const data =
        renewal.isOpen && !renewal.parentArchived && renewal.policy.status === 'ACTIVE'
          ? await listWonPriceOptions(c.env.DB, auth.context, renewal.id, parsed.data.after ?? '')
          : { options: [], nextAfter: null };
      return c.json({ success: true, data });
    } catch (error) {
      if (error instanceof RenewalCommandError)
        return fail(c, error.status, error.code, 'Yenileme bilgileri okunamadı.');
      return fail(c, 500, 'INTERNAL_ERROR', 'Kabul edilen fiyatlar okunamadı.');
    }
  });
  app.get(`${API_PREFIX}/renewals/:id/operation-context`, async (c) => {
    c.header('Cache-Control', 'private, no-store');
    const auth = await authenticateAndResolve(c);
    if ('error' in auth) return auth.error;
    try {
      const search = new URL(c.req.url).search;
      const planOnly = search === '?plan=true';
      if (search && !planOnly) return fail(c, 400, 'VALIDATION_ERROR', 'Geçersiz istek.');
      const renewal = await readRenewal(auth.context, c.env.DB, c.req.param('id'));
      const data = await readRenewalTaskContext(auth.context, c.env.DB, renewal, planOnly);
      return c.json({ success: true, data });
    } catch (error) {
      if (!(
        error instanceof RenewalCommandError ||
        error instanceof TaskForbiddenError ||
        error instanceof TaskNotFoundError
      ))
        return fail(c, 500, 'INTERNAL_ERROR', 'İşlem bilgileri okunamadı. Yeniden deneyin.');
      return fail(
        c,
        404,
        'NOT_FOUND',
        'İşlem için uygun takip bulunamadı veya bu takibe erişiminiz yok.',
      );
    }
  });
  app.get(`${API_PREFIX}/renewals/:id/conversation`, async (c) => {
    c.header('Cache-Control', 'private, no-store');
    const auth = await authenticateAndResolve(c);
    if ('error' in auth) return auth.error;
    if (new URL(c.req.url).search) return fail(c, 400, 'VALIDATION_ERROR', 'Geçersiz istek.');
    try {
      const data = await readRenewalConversation(auth.context, c.env.DB, c.req.param('id'));
      return c.json({ success: true, data });
    } catch (error) {
      if (error instanceof RenewalCommandError)
        return fail(
          c,
          error.status,
          error.code,
          'Yenileme kullanılamıyor veya bu kayda erişiminiz yok.',
        );
      return fail(c, 500, 'INTERNAL_ERROR', 'Görüşme bilgileri okunamadı.');
    }
  });
  app.get(`${API_PREFIX}/renewals/:id`, async (c) => {
    c.header('Cache-Control', 'private, no-store');
    const authenticated = await authenticateAndResolve(c);
    if ('error' in authenticated) return authenticated.error;
    try {
      return c.json({
        success: true,
        data: await readRenewal(authenticated.context, c.env.DB, c.req.param('id')),
      });
    } catch (error) {
      if (error instanceof RenewalCommandError)
        return fail(
          c,
          error.status,
          error.code,
          'Yenileme kullanılamıyor veya bu kayda erişiminiz yok.',
        );
      return fail(c, 500, 'INTERNAL_ERROR', 'Yenileme okunamadı.');
    }
  });
  app.get(`${API_PREFIX}/customers/:id/renewals`, async (c) => {
    const authenticated = await authenticateAndResolve(c);
    if ('error' in authenticated) return authenticated.error;
    const parsed = z
      .object({
        cursor: z
          .string()
          .regex(/^[A-Za-z0-9_.:-]{1,128}$/)
          .optional(),
        limit: z.coerce.number().int().min(1).max(50).default(20),
      })
      .strict()
      .safeParse(c.req.query());
    const id = c.req.param('id');
    if (!parsed.success || !/^[A-Za-z0-9_.:-]{1,128}$/.test(id))
      return fail(c, 400, 'VALIDATION_ERROR', 'Geçersiz istek.');
    try {
      const data = await listCustomerRenewals(
        authenticated.context,
        c.env.DB,
        id,
        parsed.data.cursor,
        parsed.data.limit,
      );
      c.header('Cache-Control', 'private, no-store');
      return c.json({ success: true, data, timestamp: new Date().toISOString() });
    } catch (error) {
      if (error instanceof RenewalCommandError)
        return fail(c, error.status, error.code, 'Kayıtlar okunamadı.');
      return fail(c, 500, 'INTERNAL_ERROR', 'Beklenmeyen hata.');
    }
  });

  app.get(`${API_PREFIX}/renewals/:id/interactions`, async (c) => {
    const authenticated = await authenticateAndResolve(c);
    if ('error' in authenticated) return authenticated.error;
    const renewalId = c.req.param('id');
    if (!renewalId || renewalId !== renewalId.trim() || renewalId.length > 128)
      return fail(c, 400, 'VALIDATION_ERROR', 'Geçersiz istek.');
    try {
      const result = await listRenewalInteractions(authenticated.context, c.env.DB, renewalId);
      c.header('Cache-Control', 'private, no-store');
      return c.json({ success: true, data: result, timestamp: new Date().toISOString() }, 200);
    } catch (error) {
      if (error instanceof RenewalCommandError)
        return fail(
          c,
          error.status,
          error.code,
          error.status === 403 ? 'Erişim reddedildi.' : 'Kayıt bulunamadı.',
        );
      return fail(c, 500, 'INTERNAL_ERROR', 'Beklenmeyen hata.');
    }
  });

  app.post(`${API_PREFIX}/renewals/:id/interactions`, async (c) => {
    const authenticated = await authenticateAndResolve(c);
    if ('error' in authenticated) return authenticated.error;
    const renewalId = c.req.param('id');
    if (!renewalId || !/^[A-Za-z0-9_.:-]{1,128}$/.test(renewalId))
      return fail(c, 400, 'VALIDATION_ERROR', 'Geçersiz istek.');
    const key = await secureMutationKey(c, authenticated.principal.subject);
    if (!key) return fail(c, 403, 'CSRF_OR_IDEMPOTENCY_INVALID', 'İstek doğrulanamadı.');
    let raw: unknown;
    try {
      raw = await c.req.json();
      createRenewalInteractionSchema.parse(raw);
    } catch {
      return fail(c, 400, 'VALIDATION_ERROR', 'Geçersiz istek.');
    }
    try {
      const result = await createRenewalInteraction(
        authenticated.context,
        c.env.DB,
        renewalId,
        raw,
        key,
      );
      c.header('Cache-Control', 'private, no-store');
      return c.json(
        {
          success: true,
          data: result.data,
          replayed: result.replayed,
          timestamp: new Date().toISOString(),
        },
        result.replayed ? 200 : result.status,
      );
    } catch (error) {
      if (
        error instanceof TaskForbiddenError ||
        error instanceof TaskNotFoundError ||
        error instanceof TaskReplayNotAuthorizedError
      )
        return fail(c, 404, 'NOT_FOUND', 'İşlem için uygun takip bulunamadı.');
      if (error instanceof RenewalCommandError) {
        const followupTaskId = (raw as { followup?: { taskId?: unknown } }).followup?.taskId;
        const closed =
          error.status === 409 && typeof followupTaskId === 'string'
            ? await readClosedRenewalTask(
                authenticated.context,
                c.env.DB,
                renewalId,
                followupTaskId,
              ).catch(() => null)
            : null;
        if (closed) return fail(c, 409, error.code, 'Bu takip zaten tamamlandı.', closed);
        const message =
          error.status === 403
            ? 'Erişim reddedildi.'
            : error.status === 404
              ? 'Kayıt bulunamadı.'
              : 'İşlem çakıştı.';
        return fail(c, error.status, error.code, message);
      }
      return fail(c, 500, 'INTERNAL_ERROR', 'Beklenmeyen hata.');
    }
  });
}
