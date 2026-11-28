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
      message:
        'Sunucuya bağlanılamadı veya ağ bağlantısı hatası oluştu. Lütfen bağlantınızı kontrol ediniz.',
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
      message:
        'Güvenlik oturumu yenilenmeli. Aynı işlemi güvenli biçimde yeniden denemek için Tekrar Dene seçeneğini kullanınız.',
      isRetryable: true,
      category: 'SERVER_OR_NETWORK',
    };
  }

  if (status === 403) {
    return {
      message: 'Bu işlem için yetkiniz bulunmamaktadır veya erişim reddedildi.',
      isRetryable: false,
      category: 'FORBIDDEN',
    };
  }

  if (status === 409) {
    if (errorObj?.code === 'DUPLICATE_EXTERNAL_REFERENCE') {
      return {
        message: 'Bu harici referans zaten mevcut.',
        isRetryable: false,
        category: 'DUPLICATE',
      };
    }
    return {
      message:
        'Veri başka bir işlem tarafından güncellenmiş veya işlem çakışması tespit edildi. Lütfen sayfayı yenileyip güncel durumu kontrol ediniz.',
      isRetryable: false,
      category: 'CONFLICT',
    };
  }

  if (status === 404) {
    return {
      message: 'Kayıt kullanılamıyor veya bu kaydı görme yetkiniz bulunmuyor.',
      isRetryable: false,
      category: 'NOT_FOUND',
    };
  }

  if (status >= 400 && status < 500) {
    return {
      message: 'Girdi doğrulama hatası: Geçersiz veya eksik veri sağlandı.',
      isRetryable: false,
      category: 'VALIDATION',
    };
  }

  return {
    message: 'Sunucuda geçici bir hata oluştu. Lütfen daha sonra tekrar deneyiniz.',
    isRetryable: true,
    category: 'SERVER_OR_NETWORK',
  };
}
