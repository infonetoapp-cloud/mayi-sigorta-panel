import { isSessionRejection } from './errors';
import { createApplicationIdentityResolver, IdentityResolutionError } from './identity';
import { AuthHttpError } from './routes';
import { createLocalSessionVerifier, parseLocalSessionConfig } from './session';
import type { AppDependencies, Env } from '../index';

const identityDenials: ReadonlySet<IdentityResolutionError['code']> = new Set([
  'IDENTITY_NOT_FOUND',
  'IDENTITY_REVOKED',
  'USER_NOT_FOUND',
  'USER_INACTIVE',
  'NO_ACTIVE_MEMBERSHIPS',
]);

export async function authenticateOperationalRequest(
  request: Request,
  env: Env,
  dependencies: AppDependencies,
) {
  try {
    const config = parseLocalSessionConfig(env);
    const verifier =
      dependencies.createSessionVerifier?.(config) ?? createLocalSessionVerifier({ config });
    const principal = await verifier.verify(request);
    const resolver =
      dependencies.createResolver?.(env.DB) ?? createApplicationIdentityResolver(env.DB);
    return { principal, context: await resolver.resolve(principal) };
  } catch (error) {
    if (isSessionRejection(error)) {
      throw new AuthHttpError(401, 'UNAUTHENTICATED', 'Oturum sona erdi. Yeniden giriş yapın.');
    }
    if (error instanceof IdentityResolutionError && identityDenials.has(error.code)) {
      throw new AuthHttpError(403, 'FORBIDDEN', 'Bu işlem için erişim izniniz yok.');
    }
    throw new AuthHttpError(
      503,
      'SERVICE_UNAVAILABLE',
      'Hizmete şu anda ulaşılamıyor. Yeniden deneyin.',
    );
  }
}
