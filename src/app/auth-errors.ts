import { invalidateCsrfToken } from './csrf';

const MESSAGES: Readonly<Record<string, string>> = Object.freeze({
  LOGIN_FAILED: 'E-posta veya şifre hatalı.',
  RATE_LIMITED: 'Çok fazla deneme. Bir dakika sonra tekrar deneyin.',
  TURNSTILE_REQUIRED: 'Robot doğrulamasını yeniden tamamlayın.',
  TURNSTILE_UNAVAILABLE: 'Robot doğrulaması şu anda kullanılamıyor. Tekrar deneyin.',
  REAUTH_FAILED: 'Şifre doğrulaması başarısız.',
  CURRENT_PASSWORD_FAILED: 'Mevcut şifre hatalı.',
  PASSWORD_POLICY: 'Parola 15–128 karakter olmalı ve kolay tahmin edilmemelidir.',
  PASSWORD_CONFIRMATION: 'Yeni şifreler eşleşmiyor.',
  PASSWORD_UNCHANGED: 'Farklı bir yeni şifre seçin.',
  UNAUTHORIZED: 'Oturum yenilenmeli.',
  OWNER_REQUIRED: 'Bu işlem yalnız acente sahibine açıktır.',
  INVALID_GRANTS: 'İzin bağımlılıkları veya kapsamı geçersiz.',
  CONFLICT: 'Yetki veya personel sürümü değişti. Listeyi yenileyip tekrar onaylayın.',
  ONE_TIME_RESPONSE_UNAVAILABLE:
    'İşlem daha önce tamamlandı. Geçici şifre tekrar gösterilemez; yeni onayla sıfırlayın.',
});
/** Never reflect a proxy/server raw diagnostic into security-sensitive UI. */
export function authErrorMessage(code: unknown, status: number): string {
  if (typeof code === 'string' && Object.hasOwn(MESSAGES, code)) return MESSAGES[code]!;
  if (status === 429) return MESSAGES.RATE_LIMITED!;
  if (status === 401) return MESSAGES.UNAUTHORIZED!;
  if (status === 403) return 'Bu işlem için yetkiniz veya güncel doğrulamanız bulunmuyor.';
  if (status >= 500) return 'Hizmet geçici olarak kullanılamıyor. Tekrar deneyin.';
  return 'İşlem tamamlanamadı. Girdileri ve yetkinizi kontrol edin.';
}

export interface AppErrorInfo {
  readonly message: string;
  readonly isRetryable: boolean;
  readonly category:
    'FORBIDDEN' | 'NOT_FOUND' | 'CONFLICT' | 'DUPLICATE' | 'VALIDATION' | 'SERVER_OR_NETWORK';
}

export function parseAppError(
  status: number | undefined,
  errorObj?: { code?: string; message?: string } | null,
  _rawError?: unknown,
): AppErrorInfo {
  if (status === undefined || status === 0) {
    return {
      message: 'Bağlantı kurulamadı. İnternet bağlantınızı kontrol edin.',
      isRetryable: true,
      category: 'SERVER_OR_NETWORK',
    };
  }

  if (status === 401) {
    invalidateCsrfToken();
    document.dispatchEvent(new Event('mayi-session-ended'));
    return {
      message: 'Oturum sona erdi. Yeniden giriş yapın.',
      isRetryable: false,
      category: 'FORBIDDEN',
    };
  }

  const csrfFailureCodes = new Set([
    'MISSING_CSRF_TOKEN',
    'MALFORMED_TOKEN',
    'INVALID_SIGNATURE',
    'SUBJECT_MISMATCH',
    'EXPIRED_TOKEN',
  ]);
  if (status === 403 && errorObj?.code && csrfFailureCodes.has(errorObj.code)) {
    invalidateCsrfToken();
    return {
      message: 'İşlem doğrulaması yenilenmeli. Aynı işlemi tekrar deneyin.',
      isRetryable: true,
      category: 'SERVER_OR_NETWORK',
    };
  }

  if (status === 403) {
    return {
      message: 'Bu işlem için yetkiniz yok.',
      isRetryable: false,
      category: 'FORBIDDEN',
    };
  }

  if (status === 409) {
    if (errorObj?.code === 'DUPLICATE_EXTERNAL_REFERENCE') {
      return {
        message: 'Bu dış kayıt numarası zaten kayıtlı.',
        isRetryable: false,
        category: 'DUPLICATE',
      };
    }
    return {
      message: 'Kayıt başka bir işlemde değişti. Güncel bilgileri kontrol edin.',
      isRetryable: false,
      category: 'CONFLICT',
    };
  }

  if (status === 404) {
    return {
      message: 'Kayıt bulunamadı veya erişiminiz yok.',
      isRetryable: false,
      category: 'NOT_FOUND',
    };
  }

  if (status >= 400 && status < 500) {
    return {
      message: 'Bazı bilgiler eksik veya geçersiz. Formu kontrol edin.',
      isRetryable: false,
      category: 'VALIDATION',
    };
  }

  return {
    message: 'Hizmet geçici olarak kullanılamıyor. Biraz sonra tekrar deneyin.',
    isRetryable: true,
    category: 'SERVER_OR_NETWORK',
  };
}
