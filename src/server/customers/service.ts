/**
 * Mayı Sigorta CRM — Müşteri ve Şirket Yetkilisi Domain Servisi (M2-T01)
 *
 * MİMARİ VE GÜVENLİK KURALLARI:
 * 1. Sunucu kanonik yetkilendirmesi (Server-owned action + customer_record_resolver).
 * 2. Non-disclosure Prensibi: Yetkisiz kullanıcılar hedef kaydın varlığını, tipini
 *    veya yaşam döngüsü durumunu öğrenemez (daima 404 üretilir).
 * 3. Strict Zod Şemaları: Bilinmeyen alanlar (.strict) kesinlikle reddedilir.
 *    Mass-assignment ve sahte yetki/versiyon parametreleri engellenir.
 * 4. Deterministik Idempotency ve Optimistic Concurrency (CAS version).
 * 5. Tüm mutasyonlar sunucu mülkiyetindeki kapalı CustomerDomainCommand yürütücüsüne iletilir.
 */

import { evaluatePortfolioRead } from '../auth/authorization';
import { identifiers } from './portfolio-search';
import { z } from 'zod';
import {
  nationalIdSchema,
  taxNumberSchema,
  registrationInsurerNumberSchema,
} from '../../shared/customer-registration';
import {
  vehicleFieldsSchema,
  normalizePlate,
  type CustomerVehicle,
  type VehiclePage,
} from '../../shared/vehicles';
import {
  insurerNumberNamespace,
  type InsurerCustomerNumber,
} from '../../shared/insurer-customer-number';
import {
  istanbulToday,
  validBirthDate,
  referenceSearchKey,
  occupationSearchKey,
  birthDateCutoffForAge,
  MAX_CUSTOMER_AGE_FILTER,
  MAX_CUSTOMER_OCCUPATION_LENGTH,
  type CustomerReferenceOptions,
} from '../../shared/customer-profile';
import type { AuthenticatedUserContext } from '../auth/identity';
import { evaluateAuthorization } from '../auth/authorization';
import {
  executeCustomerDomainCommand,
  replayCompletedCustomerDomainCommand,
  DomainConstraintViolationError,
} from '../mutations/internal/customer-domain-executor';
export { DomainConstraintViolationError };
import type {
  CustomerDto,
  CompanyContactDto,
  CustomerDetailDto,
  CustomerListResponseData,
  CustomerType,
  CompanyContactStatus,
  CustomerIdentityRevealDto,
  ExternalCustomerReferenceDto,
  CustomerAssignmentOptionDto,
} from '../../shared/types';
import {
  maskIdentity,
  validateIdentityFormat,
  encryptIdentity,
  decryptIdentity,
  computeIdentitySearchHash,
  type IdentityCryptoConfig,
  IdentityCryptoConfigError,
} from '../security/identity-crypto';

export class CustomerNotFoundError extends Error {
  constructor() {
    super('CUSTOMER_NOT_FOUND');
    this.name = 'CustomerNotFoundError';
  }
}

export class ContactNotFoundError extends Error {
  constructor() {
    super('CONTACT_NOT_FOUND');
    this.name = 'ContactNotFoundError';
  }
}

export class CustomerForbiddenError extends Error {
  constructor(message = 'FORBIDDEN') {
    super(message);
    this.name = 'CustomerForbiddenError';
  }
}

export class ValidationError extends Error {
  readonly details: Record<string, string>;

  constructor(message: string, details: Record<string, string> = {}) {
    super(message);
    this.name = 'ValidationError';
    this.details = details;
  }
}

// ---------------------- ZOD DOĞRULAMA ŞEMALARI (STRICT) ----------------------

const customerEmail = z.string().trim().max(254).email('Geçerli bir e-posta giriniz');
const occupationLabel = z.string().trim().min(1).max(MAX_CUSTOMER_OCCUPATION_LENGTH);
const profileFields = {
  birthDate: z
    .string()
    .refine(
      (v) => validBirthDate(v) && v <= istanbulToday(),
      'Geçerli, gelecekte olmayan bir doğum tarihi girin.',
    )
    .nullable()
    .optional(),
  referenceMembershipId: z.string().trim().min(1).max(128).nullable().optional(),
  referenceName: z.string().trim().min(1).max(120).nullable().optional(),
  occupation: occupationLabel.nullable().optional(),
};

export const CreateCustomerSchema = z
  .object({
    ...profileFields,
    nationalId: nationalIdSchema.optional(),
    taxNumber: taxNumberSchema.optional(),
    insurerNumber: registrationInsurerNumberSchema.optional(),
    type: z.enum(['INDIVIDUAL', 'COMPANY']),
    displayName: z.string().trim().min(1).max(255).optional(),
    firstName: z.string().trim().min(1).max(100).optional().nullable(),
    lastName: z.string().trim().min(1).max(100).optional().nullable(),
    companyTitle: z.string().trim().min(1).max(255).optional().nullable(),
    email: customerEmail.optional().nullable(),
    phone: z.string().trim().min(1).max(50).optional().nullable(),
    address: z.string().trim().max(1000).optional().nullable(),
  })
  .strict();

export const UpdateCustomerSchema = z
  .object({
    ...profileFields,
    expectedVersion: z.number().int().min(1, 'expectedVersion zorunludur ve en az 1 olmalıdır'),
    type: z.enum(['INDIVIDUAL', 'COMPANY']).optional(),
    displayName: z.string().trim().min(1).max(255).optional(),
    firstName: z.string().trim().min(1).max(100).optional().nullable(),
    lastName: z.string().trim().min(1).max(100).optional().nullable(),
    companyTitle: z.string().trim().min(1).max(255).optional().nullable(),
    email: customerEmail.optional().nullable(),
    phone: z.string().trim().min(1).max(50).optional().nullable(),
    address: z.string().trim().max(1000).optional().nullable(),
  })
  .strict();

export const UpdateIdentitySchema = z.union([
  z
    .object({
      expectedVersion: z.number().int().min(1, 'expectedVersion zorunludur ve en az 1 olmalıdır'),
      identityType: z.enum(['TCKN', 'VKN']),
      identityValue: z.string().trim().min(1, 'Kimlik numarası boş olamaz'),
    })
    .strict(),
  z
    .object({
      expectedVersion: z.number().int().min(1, 'expectedVersion zorunludur ve en az 1 olmalıdır'),
      clear: z.literal(true),
    })
    .strict(),
]);

export const SearchSensitiveCustomerSchema = z
  .object({
    identityType: z.enum(['TCKN', 'VKN']),
    identityValue: z.string().trim().min(1, 'Kimlik numarası boş olamaz'),
  })
  .strict();

export const AssignCustomerSchema = z
  .object({
    expectedVersion: z.number().int().min(1, 'expectedVersion zorunludur ve en az 1 olmalıdır'),
    assigneeMembershipId: z.string().trim().min(1, 'assigneeMembershipId zorunludur').max(128),
  })
  .strict();

export const ArchiveCustomerSchema = z
  .object({
    expectedVersion: z.number().int().min(1),
    reasonCode: z.string().regex(/^[A-Z][A-Z0-9_]{2,63}$/),
  })
  .strict();

export const CreateExternalReferenceSchema = z
  .object({
    expectedVersion: z.number().int().min(1, 'expectedVersion zorunludur ve en az 1 olmalıdır'),
    sourceNamespace: z.string().trim().min(1, 'sourceNamespace zorunludur').max(50),
    externalKey: z.string().trim().min(1, 'externalKey zorunludur').max(100),
  })
  .strict();

export const CreateCompanyContactSchema = z
  .object({
    firstName: z.string().trim().min(1, 'Ad boş olamaz').max(100),
    lastName: z.string().trim().min(1, 'Soyad boş olamaz').max(100),
    role: z.string().trim().max(100).optional().nullable(),
    email: customerEmail.optional().nullable(),
    phone: z.string().trim().min(1).max(50).optional().nullable(),
    isPrimary: z.boolean().optional().default(false),
  })
  .strict();

export const UpdateCompanyContactSchema = z
  .object({
    expectedVersion: z.number().int().min(1, 'expectedVersion zorunludur ve en az 1 olmalıdır'),
    firstName: z.string().trim().min(1).max(100).optional(),
    lastName: z.string().trim().min(1).max(100).optional(),
    role: z.string().trim().max(100).optional().nullable(),
    email: customerEmail.optional().nullable(),
    phone: z.string().trim().min(1).max(50).optional().nullable(),
  })
  .strict();

export const VersionOnlySchema = z
  .object({
    expectedVersion: z.number().int().min(1, 'expectedVersion zorunludur ve en az 1 olmalıdır'),
  })
  .strict();

// ---------------------- CURSOR YARDIMCILARI ----------------------

export function encodeCursor(
  sortValue: string,
  id: string,
  sortCol: string,
  order: 'asc' | 'desc',
): string {
  return Buffer.from(JSON.stringify({ v: sortValue, id, s: sortCol, o: order }), 'utf8').toString(
    'base64url',
  );
}

export function decodeCursor(
  cursor: string,
  expectedSortCol: string,
  expectedOrder: 'asc' | 'desc',
): { v: string; id: string } {
  try {
    const raw = Buffer.from(cursor, 'base64url').toString('utf8');
    const parsed = JSON.parse(raw) as { v?: unknown; id?: unknown; s?: unknown; o?: unknown };
    if (
      typeof parsed.v === 'string' &&
      typeof parsed.id === 'string' &&
      parsed.id.length > 0 &&
      typeof parsed.s === 'string' &&
      typeof parsed.o === 'string'
    ) {
      if (parsed.s !== expectedSortCol || parsed.o.toLowerCase() !== expectedOrder.toLowerCase()) {
        throw new ValidationError(
          'Sayfalama imleci mevcut sıralama alanı veya yönü ile uyuşmuyor.',
        );
      }
      return { v: parsed.v, id: parsed.id };
    }
    throw new ValidationError('Sayfalama imleci biçimi geçersiz.');
  } catch (err) {
    if (err instanceof ValidationError) throw err;
    throw new ValidationError('Geçersiz sayfalama imleci (cursor).');
  }
}

// ---------------------- DTO DÖNÜŞTÜRÜCÜLER ----------------------

export interface RawCustomerRow {
  birth_date?: string | null;
  occupation?: string | null;
  reference_membership_id?: string | null;
  reference_name?: string | null;
  id: string;
  agency_id: string;
  type: string;
  display_name: string;
  first_name: string | null;
  last_name: string | null;
  company_title: string | null;
  email: string | null;
  phone: string | null;
  address: string | null;
  assignee_membership_id: string;
  archived_at: string | null;
  archived_by_membership_id: string | null;
  archive_reason_code: string | null;
  identity_type?: string | null;
  identity_ciphertext?: string | null;
  identity_iv?: string | null;
  identity_tag?: string | null;
  identity_search_hash?: string | null;
  identity_key_version?: number | null;
  version: number;
  created_at: string;
  updated_at: string;
}

export interface RawContactRow {
  id: string;
  agency_id: string;
  customer_id: string;
  first_name: string;
  last_name: string;
  role: string | null;
  email: string | null;
  phone: string | null;
  is_primary: number;
  status: string;
  version: number;
  created_at: string;
  updated_at: string;
}

export function toCustomerDto(row: RawCustomerRow): CustomerDto {
  const hasIdentity = Boolean(row.identity_ciphertext);
  return {
    birthDate: row.birth_date ?? null,
    occupation: row.occupation ?? null,
    referenceMembershipId: row.reference_membership_id ?? null,
    referenceName: row.reference_name ?? null,
    id: row.id,
    agencyId: row.agency_id,
    type: row.type as CustomerType,
    displayName: row.display_name,
    firstName: row.first_name,
    lastName: row.last_name,
    companyTitle: row.company_title,
    email: row.email,
    phone: row.phone,
    address: row.address,
    assigneeMembershipId: row.assignee_membership_id,
    archivedAt: row.archived_at,
    archivedByMembershipId: row.archived_by_membership_id,
    archiveReasonCode: row.archive_reason_code,
    hasIdentity,
    identityMasked: maskIdentity(hasIdentity),
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function toCompanyContactDto(row: RawContactRow): CompanyContactDto {
  return {
    id: row.id,
    agencyId: row.agency_id,
    customerId: row.customer_id,
    firstName: row.first_name,
    lastName: row.last_name,
    role: row.role,
    email: row.email,
    phone: row.phone,
    isPrimary: row.is_primary === 1,
    status: row.status as CompanyContactStatus,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

// ---------------------- MÜŞTERİ HİZMET FONKSİYONLARI ----------------------

export interface CustomerMutationOptions {
  identityCryptoConfig?: () => IdentityCryptoConfig;
  correlationId: string;
  idempotencyKey: string;
}

async function resolveProfileFields(
  db: D1Database,
  agencyId: string,
  type: string,
  data: z.infer<typeof UpdateCustomerSchema> | z.infer<typeof CreateCustomerSchema>,
) {
  if (type !== 'INDIVIDUAL' && data.birthDate != null)
    throw new ValidationError('Doğum tarihi yalnız bireysel müşteriler içindir.');
  if (type !== 'INDIVIDUAL' && data.occupation != null)
    throw new ValidationError('Meslek yalnız bireysel müşteriler içindir.');
  const profile: {
    birthDate?: string | null;
    occupation?: string | null;
    referenceMembershipId?: string | null;
    referenceName?: string | null;
  } = {};
  if (data.birthDate !== undefined) profile.birthDate = data.birthDate;
  if (data.occupation !== undefined) profile.occupation = data.occupation;
  if (data.referenceMembershipId !== undefined || data.referenceName !== undefined) {
    profile.referenceMembershipId = data.referenceMembershipId ?? null;
    profile.referenceName = data.referenceName ?? null;
    if (profile.referenceMembershipId) {
      const person = await db
        .prepare(
          `SELECT u.display_name FROM agency_memberships m JOIN users u ON u.id=m.user_id WHERE m.agency_id=? AND m.id=? AND m.status='ACTIVE' AND u.status='ACTIVE' AND length(trim(u.display_name)) BETWEEN 1 AND 120`,
        )
        .bind(agencyId, profile.referenceMembershipId)
        .first<{ display_name: string }>();
      if (!person)
        throw new ValidationError(
          'Referans kişi kullanılamıyor. Aktif çalışan seçin veya elle isim girin.',
        );
      profile.referenceName = person.display_name;
    }
  }
  return profile;
}

/** Narrow name directory. No emails, grants, credentials or cross-agency personnel data. */
export async function listCustomerReferenceOptions(
  db: D1Database,
  context: AuthenticatedUserContext,
  cursor?: string,
): Promise<CustomerReferenceOptions> {
  const active = context.memberships[0];
  if (!active || active.status !== 'ACTIVE') throw new CustomerForbiddenError();
  if (cursor !== undefined && (!cursor.trim() || cursor.length > 128))
    throw new ValidationError('Geçersiz sayfalama.');
  const resource = {
    agencyId: active.agencyId,
    assigneeMembershipId: active.id,
    isCollection: true,
  };
  const read = await evaluateAuthorization(db, { context, action: 'customer.read', resource });
  if (read.decision !== 'ALLOW') throw new CustomerForbiddenError();
  const result = await db
    .prepare(
      `SELECT m.id AS membershipId,u.display_name AS displayName FROM agency_memberships m JOIN users u ON u.id=m.user_id WHERE m.agency_id=? AND m.status='ACTIVE' AND u.status='ACTIVE' AND length(trim(u.display_name)) BETWEEN 1 AND 120 AND m.id>? ORDER BY m.id LIMIT 51`,
    )
    .bind(active.agencyId, cursor ?? '')
    .all<{ membershipId: string; displayName: string }>();
  const items = result.results.slice(0, 50);
  return { items, nextCursor: result.results.length > 50 ? items.at(-1)!.membershipId : null };
}

export async function createCustomer(
  db: D1Database,
  context: AuthenticatedUserContext,
  rawPayload: unknown,
  options: CustomerMutationOptions,
): Promise<CustomerDto> {
  const activeMembership = context.memberships[0];
  if (!activeMembership || activeMembership.status !== 'ACTIVE') {
    throw new CustomerForbiddenError('Aktif üyelik bulunamadı.');
  }

  const parsed = CreateCustomerSchema.safeParse(rawPayload);
  if (!parsed.success) {
    const details: Record<string, string> = {};
    for (const issue of parsed.error.issues) {
      details[issue.path.join('.')] = issue.message;
    }
    throw new ValidationError('Geçersiz müşteri verisi', details);
  }
  const data = parsed.data;

  if (data.type === 'INDIVIDUAL') {
    if (!data.firstName || !data.lastName || data.companyTitle) {
      throw new DomainConstraintViolationError(
        'INDIVIDUAL_NAMES_REQUIRED',
        'Bireysel müşteride ad ve soyad zorunludur ve şirket unvanı bulunamaz.',
      );
    }
  } else if (data.type === 'COMPANY') {
    if (!data.companyTitle || data.firstName || data.lastName) {
      throw new DomainConstraintViolationError(
        'COMPANY_TITLE_REQUIRED',
        'Kurumsal müşteride şirket unvanı zorunludur ve ad/soyad bulunamaz.',
      );
    }
  }

  const firstName = data.type === 'INDIVIDUAL' ? (data.firstName?.trim() ?? null) : null;
  const lastName = data.type === 'INDIVIDUAL' ? (data.lastName?.trim() ?? null) : null;
  const companyTitle = data.type === 'COMPANY' ? (data.companyTitle?.trim() ?? null) : null;
  const computedDisplayName =
    data.type === 'INDIVIDUAL' ? `${firstName} ${lastName}`.trim() : companyTitle!;

  const agencyId = activeMembership.agencyId;
  const assigneeMembershipId = activeMembership.id;
  const customerId = crypto.randomUUID();

  // Yetkilendirme değerlendirmesi
  const authz = await evaluateAuthorization(db, {
    context,
    action: 'customer.create',
    resource: {
      agencyId,
      assigneeMembershipId,
      isCreate: true,
    },
  });

  if (authz.decision !== 'ALLOW') {
    throw new CustomerForbiddenError('Müşteri oluşturma yetkiniz bulunmamaktadır.');
  }

  if (data.type !== 'COMPANY' && data.taxNumber !== undefined)
    throw new ValidationError('Vergi no yalnız kurumsal müşteride kullanılır.', {
      taxNumber: 'Bireysel müşteri için vergi no gönderilemez.',
    });
  if (data.type !== 'INDIVIDUAL' && data.nationalId !== undefined)
    throw new ValidationError('T.C. kimlik no yalnız bireysel müşteride kullanılır.');
  let identity;
  const number = data.nationalId ?? data.taxNumber;
  if (number !== undefined) {
    const identityAuth = await evaluateAuthorization(db, {
      context,
      action: 'customer.identity.update',
      resource: { agencyId, assigneeMembershipId, isCreate: true },
    });
    if (identityAuth.decision !== 'ALLOW')
      throw new CustomerForbiddenError(
        'Bu numarayı kaydetmek için kimlik bilgisi yazma yetkisi gereklidir.',
      );
    if (!options.identityCryptoConfig)
      throw new IdentityCryptoConfigError('Kimlik şifreleme altyapısı kullanılamıyor.');
    identity = await encryptIdentity(number, options.identityCryptoConfig());
  }
  // Never fingerprint a personal or tax number with an unkeyed hash.
  const safePayload = { ...(rawPayload as Record<string, unknown>) };
  delete safePayload.taxNumber;
  delete safePayload.nationalId;
  const payload = identity
    ? data.type === 'INDIVIDUAL'
      ? { ...safePayload, nationalIdSearchHash: identity.searchHash }
      : { ...safePayload, taxNumberSearchHash: identity.searchHash }
    : rawPayload;
  const now = new Date().toISOString();
  const replay = await replayCompletedCustomerDomainCommand<CustomerDto>({
    db,
    agencyId,
    actorUserId: context.userId,
    actorMembershipId: activeMembership.id,
    actorIdentityId: context.identityId,
    idempotencyKey: options.idempotencyKey,
    payload,
    command: {
      kind: 'customer.create',
      identity,
      insurerNumber: data.insurerNumber,
      customerId,
      type: data.type,
      displayName: computedDisplayName,
    },
  });
  if (replay) return replay.body;
  // Historical completed requests remain replayable; every NEW registration needs these fields.
  if (data.type === 'COMPANY' && !identity)
    throw new ValidationError('Kurumsal müşteride vergi no zorunludur.', {
      taxNumber: 'Vergi no zorunludur.',
    });
  if (data.insurerNumber) {
    const insurer = await db
      .prepare("SELECT id FROM insurers WHERE id=? AND agency_id=? AND status='ACTIVE'")
      .bind(data.insurerNumber.insurerId, agencyId)
      .first();
    if (!insurer)
      throw new ValidationError('Geçerli ve aktif bir sigorta şirketi seçin.', {
        insurerNumber: 'Sigorta şirketi kullanılamıyor.',
      });
  }
  const profile = await resolveProfileFields(db, agencyId, data.type, data);
  const resultDto: CustomerDto = {
    ...profile,
    id: customerId,
    agencyId,
    type: data.type,
    displayName: computedDisplayName,
    firstName,
    lastName,
    companyTitle,
    email: data.email ?? null,
    phone: data.phone ?? null,
    address: data.address ?? null,
    assigneeMembershipId,
    archivedAt: null,
    archivedByMembershipId: null,
    archiveReasonCode: null,
    hasIdentity: !!identity,
    identityMasked: maskIdentity(!!identity),
    version: 1,
    createdAt: now,
    updatedAt: now,
  };

  const mutationResult = await executeCustomerDomainCommand({
    db,
    agencyId,
    actorUserId: context.userId,
    actorMembershipId: activeMembership.id,
    actorIdentityId: context.identityId,
    expectedPermissionVersion: activeMembership.permissionVersion,
    correlationId: options.correlationId,
    idempotencyKey: options.idempotencyKey,
    payload,
    command: {
      kind: 'customer.create',
      identity,
      insurerNumber: data.insurerNumber,
      ...profile,
      customerId,
      type: data.type,
      displayName: computedDisplayName,
      firstName,
      lastName,
      companyTitle,
      email: data.email ?? null,
      phone: data.phone ?? null,
      address: data.address ?? null,
    },
    resultProducer: () => ({ status: 201, body: resultDto }),
  });

  return mutationResult.body;
}

export async function updateCustomer(
  db: D1Database,
  context: AuthenticatedUserContext,
  customerId: string,
  rawPayload: unknown,
  options: CustomerMutationOptions,
): Promise<CustomerDto> {
  const activeMembership = context.memberships[0];
  if (!activeMembership || activeMembership.status !== 'ACTIVE') {
    throw new CustomerForbiddenError('Aktif üyelik bulunamadı.');
  }
  const agencyId = activeMembership.agencyId;

  // Mevcut müşteriyi yükle
  const existing = await db
    .prepare('SELECT * FROM customers WHERE id = ? AND agency_id = ?')
    .bind(customerId, agencyId)
    .first<RawCustomerRow>();

  if (!existing) {
    throw new CustomerNotFoundError();
  }

  // Yetkilendirme değerlendirmesi (önce yetki kontrolü - non-disclosure)
  const authz = await evaluateAuthorization(db, {
    context,
    action: 'customer.update',
    resource: {
      agencyId: existing.agency_id,
      id: existing.id,
      assigneeMembershipId: existing.assignee_membership_id,
    },
  });

  if (authz.decision !== 'ALLOW') {
    throw new CustomerNotFoundError();
  }

  const parsed = UpdateCustomerSchema.safeParse(rawPayload);
  if (!parsed.success) {
    const details: Record<string, string> = {};
    for (const issue of parsed.error.issues) {
      details[issue.path.join('.')] = issue.message;
    }
    throw new ValidationError('Geçersiz güncelleme verisi', details);
  }
  const data = parsed.data;

  if (data.type !== undefined && data.type !== existing.type) {
    throw new DomainConstraintViolationError(
      'CANNOT_CHANGE_CUSTOMER_TYPE',
      'Müşteri türü değiştirilemez.',
    );
  }

  const replay = await replayCompletedCustomerDomainCommand<CustomerDto>({
    db,
    agencyId,
    actorUserId: context.userId,
    actorMembershipId: activeMembership.id,
    actorIdentityId: context.identityId,
    idempotencyKey: options.idempotencyKey,
    payload: rawPayload,
    command: {
      kind: 'customer.update',
      customerId,
      expectedVersion: data.expectedVersion,
      changedFields: [],
    },
  });
  if (replay) return replay.body;
  const profile = await resolveProfileFields(db, agencyId, existing.type, data);

  // Tip uyumluluk kontrolleri (INDIVIDUAL vs COMPANY)
  if (existing.type === 'INDIVIDUAL' && data.companyTitle) {
    throw new DomainConstraintViolationError(
      'INDIVIDUAL_NAMES_REQUIRED',
      'Bireysel müşteride şirket unvanı bulunamaz.',
    );
  }
  if (existing.type === 'COMPANY' && (data.firstName || data.lastName)) {
    throw new DomainConstraintViolationError(
      'COMPANY_TITLE_REQUIRED',
      'Kurumsal müşteride kişi adı/soyadı bulunamaz.',
    );
  }

  const finalFirstName = data.firstName !== undefined ? data.firstName : existing.first_name;
  const finalLastName = data.lastName !== undefined ? data.lastName : existing.last_name;
  const finalCompanyTitle =
    data.companyTitle !== undefined ? data.companyTitle : existing.company_title;
  const computedDisplayName =
    data.displayName ??
    (existing.type === 'INDIVIDUAL'
      ? `${finalFirstName ?? ''} ${finalLastName ?? ''}`.trim()
      : (finalCompanyTitle ?? existing.display_name));

  const changedFields: string[] = [];
  for (const field of [
    'birthDate',
    'occupation',
    'referenceMembershipId',
    'referenceName',
  ] as const) {
    const old = toCustomerDto(existing)[field] ?? null;
    if (profile[field] !== undefined && profile[field] !== old) changedFields.push(field);
  }
  if (computedDisplayName !== existing.display_name) {
    changedFields.push('displayName');
  }
  if (data.firstName !== undefined && data.firstName !== existing.first_name) {
    changedFields.push('firstName');
  }
  if (data.lastName !== undefined && data.lastName !== existing.last_name) {
    changedFields.push('lastName');
  }
  if (data.companyTitle !== undefined && data.companyTitle !== existing.company_title) {
    changedFields.push('companyTitle');
  }
  if (data.email !== undefined && data.email !== existing.email) {
    changedFields.push('email');
  }
  if (data.phone !== undefined && data.phone !== existing.phone) {
    changedFields.push('phone');
  }
  if (data.address !== undefined && data.address !== existing.address) {
    changedFields.push('address');
  }

  const nextVersion = data.expectedVersion + 1;
  const now = new Date().toISOString();

  const hasIdentity = Boolean(existing.identity_ciphertext);
  const updatedDto: CustomerDto = {
    birthDate: existing.birth_date ?? null,
    occupation: existing.occupation ?? null,
    referenceMembershipId: existing.reference_membership_id ?? null,
    referenceName: existing.reference_name ?? null,
    ...profile,
    id: existing.id,
    agencyId: existing.agency_id,
    type: existing.type as CustomerType,
    displayName: computedDisplayName,
    firstName: finalFirstName,
    lastName: finalLastName,
    companyTitle: finalCompanyTitle,
    email: data.email !== undefined ? data.email : existing.email,
    phone: data.phone !== undefined ? data.phone : existing.phone,
    address: data.address !== undefined ? data.address : existing.address,
    assigneeMembershipId: existing.assignee_membership_id,
    archivedAt: existing.archived_at,
    archivedByMembershipId: existing.archived_by_membership_id,
    archiveReasonCode: existing.archive_reason_code,
    hasIdentity,
    identityMasked: maskIdentity(hasIdentity),
    version: nextVersion,
    createdAt: existing.created_at,
    updatedAt: now,
  };

  const mutationResult = await executeCustomerDomainCommand({
    db,
    agencyId,
    actorUserId: context.userId,
    actorMembershipId: activeMembership.id,
    actorIdentityId: context.identityId,
    expectedPermissionVersion: activeMembership.permissionVersion,
    correlationId: options.correlationId,
    idempotencyKey: options.idempotencyKey,
    payload: rawPayload,
    command: {
      kind: 'customer.update',
      ...profile,
      customerId,
      expectedVersion: data.expectedVersion,
      displayName: computedDisplayName,
      firstName: data.firstName,
      lastName: data.lastName,
      companyTitle: data.companyTitle,
      email: data.email,
      phone: data.phone,
      address: data.address,
      changedFields,
    },
    resultProducer: () => ({ status: 200, body: updatedDto }),
  });

  return mutationResult.body;
}

export async function getCustomer(
  db: D1Database,
  context: AuthenticatedUserContext,
  customerId: string,
): Promise<CustomerDetailDto> {
  const activeMembership = context.memberships[0];
  if (!activeMembership || activeMembership.status !== 'ACTIVE') {
    throw new CustomerForbiddenError('Aktif üyelik bulunamadı.');
  }
  const agencyId = activeMembership.agencyId;

  const row = await db
    .prepare('SELECT * FROM customers WHERE id = ? AND agency_id = ?')
    .bind(customerId, agencyId)
    .first<RawCustomerRow>();

  if (!row) {
    throw new CustomerNotFoundError();
  }

  const authz = await evaluateAuthorization(db, {
    context,
    action: 'customer.read',
    resource: {
      agencyId: row.agency_id,
      id: row.id,
      assigneeMembershipId: row.assignee_membership_id,
    },
  });

  if (authz.decision !== 'ALLOW') {
    throw new CustomerNotFoundError();
  }

  const baseDto = toCustomerDto(row);

  if (row.type === 'COMPANY') {
    const contactRows = await db
      .prepare(
        `SELECT * FROM company_contacts
         WHERE customer_id = ? AND agency_id = ?
         ORDER BY is_primary DESC, created_at ASC`,
      )
      .bind(customerId, agencyId)
      .all<RawContactRow>();

    const contacts = (contactRows.results || []).map(toCompanyContactDto);
    return { ...baseDto, contacts };
  }

  return baseDto;
}

export interface ListCustomersQuery {
  referenceMembershipId?: string;
  reference?: string;
  occupation?: string;
  occupationSearch?: string;
  ageMin?: string;
  ageMax?: string;
  limit?: number | string;
  cursor?: string;
  sort?: string;
  order?: string;
  type?: string;
  search?: string;
}

function parseAgeFilter(value: string | undefined) {
  if (value === undefined) return undefined;
  if (!/^\d{1,4}$/.test(value) || Number(value) > MAX_CUSTOMER_AGE_FILTER)
    throw new ValidationError('Yaş sıfır veya pozitif bir tam sayı olmalıdır.');
  return Number(value);
}

export async function listCustomers(
  db: D1Database,
  context: AuthenticatedUserContext,
  query: ListCustomersQuery,
): Promise<CustomerListResponseData> {
  const activeMembership = context.memberships[0];
  if (!activeMembership || activeMembership.status !== 'ACTIVE') {
    throw new CustomerForbiddenError('Aktif üyelik bulunamadı.');
  }
  const agencyId = activeMembership.agencyId;

  const authz = await evaluateAuthorization(db, {
    context,
    action: 'customer.read',
    resource: {
      agencyId,
      assigneeMembershipId: activeMembership.id,
    },
  });

  if (authz.decision !== 'ALLOW') {
    throw new CustomerForbiddenError('Müşteri listeleme yetkiniz bulunmamaktadır.');
  }

  const rawLimit = Number(query.limit);
  const limit = Number.isInteger(rawLimit) && rawLimit >= 1 && rawLimit <= 100 ? rawLimit : 50;

  if (query.sort !== undefined && query.sort !== null && query.sort !== '') {
    if (
      ![
        'createdAt',
        'created_at',
        'displayName',
        'display_name',
        'updatedAt',
        'updated_at',
      ].includes(query.sort)
    ) {
      throw new ValidationError('Geçersiz sıralama alanı: ' + query.sort);
    }
  }
  const sort = query.sort || 'createdAt';

  if (query.order !== undefined && query.order !== null && query.order !== '') {
    if (!['asc', 'desc'].includes(query.order.toLowerCase())) {
      throw new ValidationError('Geçersiz sıralama yönü: ' + query.order);
    }
  }
  const order = (query.order ? query.order.toLowerCase() : 'desc') as 'asc' | 'desc';

  if (query.type !== undefined && query.type !== null && query.type !== '') {
    if (!['INDIVIDUAL', 'COMPANY'].includes(query.type)) {
      throw new ValidationError('Geçersiz müşteri türü: ' + query.type);
    }
  }

  const sortColMap: Record<string, string> = {
    createdAt: 'created_at',
    created_at: 'created_at',
    displayName: 'display_name',
    display_name: 'display_name',
    updatedAt: 'updated_at',
    updated_at: 'updated_at',
  };
  const sortCol = sortColMap[sort] || 'created_at';

  const conditions: string[] = ['agency_id = ?'];
  const params: unknown[] = [agencyId];

  if (authz.effectiveScope === 'ASSIGNED') {
    conditions.push('assignee_membership_id = ?');
    params.push(activeMembership.id);
  }

  if (query.type === 'INDIVIDUAL' || query.type === 'COMPANY') {
    conditions.push('type = ?');
    params.push(query.type);
  }

  if (query.referenceMembershipId !== undefined) {
    if (!query.referenceMembershipId.trim() || query.referenceMembershipId.length > 128)
      throw new ValidationError('Geçersiz referans kişi.');
    conditions.push('reference_membership_id = ?');
    params.push(query.referenceMembershipId);
  }
  if (query.reference !== undefined) {
    if (!query.reference.trim() || query.reference.length > 120)
      throw new ValidationError('Geçersiz referans araması.');
    conditions.push('instr(reference_search_key, ?) > 0');
    params.push(referenceSearchKey(query.reference));
  }
  if (query.occupation !== undefined || query.occupationSearch !== undefined) {
    const label = occupationLabel.safeParse(query.occupation ?? query.occupationSearch);
    if (!label.success || (query.occupation !== undefined && query.occupationSearch !== undefined))
      throw new ValidationError('Geçersiz meslek filtresi.');
    conditions.push(
      query.occupation !== undefined
        ? 'occupation_search_key = ?'
        : 'instr(occupation_search_key, ?) > 0',
    );
    params.push(occupationSearchKey(label.data));
  }
  const ageMin = parseAgeFilter(query.ageMin);
  const ageMax = parseAgeFilter(query.ageMax);
  if (ageMin !== undefined || ageMax !== undefined) {
    if (ageMin !== undefined && ageMax !== undefined && ageMin > ageMax)
      throw new ValidationError('En küçük yaş en büyük yaştan fazla olamaz.');
    const today = istanbulToday();
    conditions.push("type = 'INDIVIDUAL'", "birth_date >= '0001-01-01'", 'birth_date <= ?');
    params.push(birthDateCutoffForAge(today, ageMin ?? 0));
    if (ageMax !== undefined) {
      conditions.push('birth_date > ?');
      params.push(birthDateCutoffForAge(today, ageMax + 1));
    }
  }

  // Search candidates by id before sorting, even for a very common term.
  const term = typeof query.search === 'string' ? query.search.trim() : '';
  let from = 'customers';
  const fromParams: unknown[] = [];
  if (term) {
    if (term.length > 200)
      throw new ValidationError('Müşteri araması en fazla 200 karakter olabilir.');
    let tokens: string[];
    try {
      tokens = customerSearchTokens(term);
    } catch (error) {
      if (error instanceof CustomerSearchTermError)
        throw new ValidationError('Müşteri araması en az 2 karakter olmalıdır.');
      throw error;
    }
    let includePolicies = false;
    let candidates = '';
    const lookup = identifiers(agencyId, term);
    if (lookup.selects.length) {
      const { related: policy, health } = await evaluatePortfolioRead(
        db,
        context,
        agencyId,
        'coverage',
        false,
      );
      if (
        policy?.decision === 'ALLOW' &&
        (policy.effectiveScope === 'AGENCY' || policy.effectiveScope === 'ASSIGNED')
      ) {
        includePolicies = true;
        const restrictions = ['sp.agency_id=?'];
        fromParams.push(...lookup.params, agencyId);
        if (policy.effectiveScope === 'ASSIGNED') {
          restrictions.push('(sp.assignee_membership_id=? OR sc.assignee_membership_id=?)');
          fromParams.push(activeMembership.id, activeMembership.id);
        }
        if (health?.decision !== 'ALLOW') restrictions.push("sb.data_classification='GENERAL'");
        else if (health.effectiveScope === 'ASSIGNED') {
          restrictions.push(
            "(sb.data_classification='GENERAL' OR sp.assignee_membership_id=? OR sc.assignee_membership_id=?)",
          );
          fromParams.push(activeMembership.id, activeMembership.id);
        }
        candidates += ` UNION ALL SELECT sp.customer_id FROM (${lookup.selects.join(' UNION ')}) hit CROSS JOIN policies sp ON sp.id=hit.id CROSS JOIN insurance_branches sb ON sb.agency_id=sp.agency_id AND sb.id=sp.branch_id CROSS JOIN customers sc ON sc.agency_id=sp.agency_id AND sc.id=sp.customer_id WHERE ${restrictions.join(' AND ')}`;
      }
    }
    const match = customerIdsMatchingSql(agencyId, tokens, includePolicies);
    fromParams.unshift(...match.params);
    from = `(SELECT DISTINCT customer_id FROM (${match.sql}${candidates})) search_match CROSS JOIN customers ON customers.id = search_match.customer_id`;
  }

  // Kararlı imleç (Strict cursor decode & sort/order match)
  if (query.cursor) {
    const decoded = decodeCursor(query.cursor, sortCol, order);
    const op = order === 'asc' ? '>' : '<';
    conditions.push(`(${sortCol} ${op} ? OR (${sortCol} = ? AND id ${op} ?))`);
    params.push(decoded.v, decoded.v, decoded.id);
  }

  const orderDir = order.toUpperCase();
  const sql = `
    SELECT customers.* FROM ${from}
    WHERE ${conditions.join(' AND ')}
    ORDER BY ${sortCol} ${orderDir}, id ${orderDir}
    LIMIT ?
  `;
  params.push(limit + 1);

  const queryResult = await db
    .prepare(sql)
    .bind(...fromParams, ...params)
    .all<RawCustomerRow>();
  const rows = queryResult.results || [];

  const hasMore = rows.length > limit;
  const items = hasMore ? rows.slice(0, limit) : rows;

  let nextCursor: string | null = null;
  if (hasMore && items.length > 0) {
    const lastItem = items[items.length - 1];
    if (lastItem) {
      const sortVal = String((lastItem as unknown as Record<string, unknown>)[sortCol]);
      nextCursor = encodeCursor(sortVal, lastItem.id, sortCol, order);
    }
  }

  return {
    items: items.map(toCustomerDto),
    nextCursor,
    hasMore,
  };
}

// ---------------------- ŞİRKET YETKİLİSİ (CONTACT) HİZMETLERİ ----------------------

export async function createCompanyContact(
  db: D1Database,
  context: AuthenticatedUserContext,
  customerId: string,
  rawPayload: unknown,
  options: CustomerMutationOptions,
): Promise<CompanyContactDto> {
  const activeMembership = context.memberships[0];
  if (!activeMembership || activeMembership.status !== 'ACTIVE') {
    throw new CustomerForbiddenError('Aktif üyelik bulunamadı.');
  }
  const agencyId = activeMembership.agencyId;

  // 1. Üst müşteriyi yükle
  const customer = await db
    .prepare('SELECT * FROM customers WHERE id = ? AND agency_id = ?')
    .bind(customerId, agencyId)
    .first<RawCustomerRow>();

  if (!customer) {
    throw new CustomerNotFoundError();
  }

  // 2. Yetkilendirme değerlendirmesi (ÖNCE yetkilendirme - non-disclosure)
  const authz = await evaluateAuthorization(db, {
    context,
    action: 'company_contact.create',
    resource: {
      agencyId: customer.agency_id,
      customerId: customer.id,
      parentAssigneeMembershipId: customer.assignee_membership_id,
    },
  });

  if (authz.decision !== 'ALLOW') {
    throw new CustomerNotFoundError();
  }

  // 3. Domain invariant kontrolü (YETKİLENDİRMEDEN SONRA)
  if (customer.type !== 'COMPANY') {
    throw new DomainConstraintViolationError(
      'INDIVIDUAL_CONTACT_PROHIBITED',
      'Yalnızca kurumsal müşterilere (COMPANY) şirket yetkilisi eklenebilir.',
    );
  }

  const parsed = CreateCompanyContactSchema.safeParse(rawPayload);
  if (!parsed.success) {
    const details: Record<string, string> = {};
    for (const issue of parsed.error.issues) {
      details[issue.path.join('.')] = issue.message;
    }
    throw new ValidationError('Geçersiz yetkili verisi', details);
  }
  const data = parsed.data;

  const contactId = crypto.randomUUID();
  const now = new Date().toISOString();

  const resultDto: CompanyContactDto = {
    id: contactId,
    agencyId,
    customerId,
    firstName: data.firstName,
    lastName: data.lastName,
    role: data.role ?? null,
    email: data.email ?? null,
    phone: data.phone ?? null,
    isPrimary: data.isPrimary,
    status: 'ACTIVE',
    version: 1,
    createdAt: now,
    updatedAt: now,
  };

  const mutationResult = await executeCustomerDomainCommand({
    db,
    agencyId,
    actorUserId: context.userId,
    actorMembershipId: activeMembership.id,
    actorIdentityId: context.identityId,
    expectedPermissionVersion: activeMembership.permissionVersion,
    correlationId: options.correlationId,
    idempotencyKey: options.idempotencyKey,
    payload: rawPayload,
    command: {
      kind: 'company_contact.create',
      customerId,
      contactId,
      firstName: data.firstName,
      lastName: data.lastName,
      role: data.role ?? null,
      email: data.email ?? null,
      phone: data.phone ?? null,
      isPrimary: data.isPrimary,
    },
    resultProducer: () => ({ status: 201, body: resultDto }),
  });

  return mutationResult.body;
}

export async function updateCompanyContact(
  db: D1Database,
  context: AuthenticatedUserContext,
  customerId: string,
  contactId: string,
  rawPayload: unknown,
  options: CustomerMutationOptions,
): Promise<CompanyContactDto> {
  const activeMembership = context.memberships[0];
  if (!activeMembership || activeMembership.status !== 'ACTIVE') {
    throw new CustomerForbiddenError('Aktif üyelik bulunamadı.');
  }
  const agencyId = activeMembership.agencyId;

  // 1. Üst müşteriyi yükle
  const customer = await db
    .prepare('SELECT * FROM customers WHERE id = ? AND agency_id = ?')
    .bind(customerId, agencyId)
    .first<RawCustomerRow>();
  if (!customer) throw new CustomerNotFoundError();

  // 2. Yetkilendirme değerlendirmesi (ÖNCE yetkilendirme - non-disclosure)
  const authz = await evaluateAuthorization(db, {
    context,
    action: 'company_contact.update',
    resource: {
      agencyId: customer.agency_id,
      customerId: customer.id,
      parentAssigneeMembershipId: customer.assignee_membership_id,
    },
  });

  if (authz.decision !== 'ALLOW') {
    throw new CustomerNotFoundError();
  }

  // 3. Yetkili kaydını yükle
  const contact = await db
    .prepare('SELECT * FROM company_contacts WHERE id = ? AND customer_id = ? AND agency_id = ?')
    .bind(contactId, customerId, agencyId)
    .first<RawContactRow>();
  if (!contact) throw new ContactNotFoundError();

  const parsed = UpdateCompanyContactSchema.safeParse(rawPayload);
  if (!parsed.success) {
    const details: Record<string, string> = {};
    for (const issue of parsed.error.issues) {
      details[issue.path.join('.')] = issue.message;
    }
    throw new ValidationError('Geçersiz yetkili güncelleme verisi', details);
  }
  const data = parsed.data;

  const changedFields: string[] = [];
  if (data.firstName !== undefined && data.firstName !== contact.first_name) {
    changedFields.push('firstName');
  }
  if (data.lastName !== undefined && data.lastName !== contact.last_name) {
    changedFields.push('lastName');
  }
  if (data.role !== undefined && data.role !== contact.role) {
    changedFields.push('role');
  }
  if (data.email !== undefined && data.email !== contact.email) {
    changedFields.push('email');
  }
  if (data.phone !== undefined && data.phone !== contact.phone) {
    changedFields.push('phone');
  }

  const now = new Date().toISOString();
  const nextVersion = data.expectedVersion + 1;

  const updatedDto: CompanyContactDto = {
    id: contact.id,
    agencyId: contact.agency_id,
    customerId: contact.customer_id,
    firstName: data.firstName ?? contact.first_name,
    lastName: data.lastName ?? contact.last_name,
    role: data.role !== undefined ? data.role : contact.role,
    email: data.email !== undefined ? data.email : contact.email,
    phone: data.phone !== undefined ? data.phone : contact.phone,
    isPrimary: contact.is_primary === 1,
    status: contact.status as CompanyContactStatus,
    version: nextVersion,
    createdAt: contact.created_at,
    updatedAt: now,
  };

  const mutationResult = await executeCustomerDomainCommand({
    db,
    agencyId,
    actorUserId: context.userId,
    actorMembershipId: activeMembership.id,
    actorIdentityId: context.identityId,
    expectedPermissionVersion: activeMembership.permissionVersion,
    correlationId: options.correlationId,
    idempotencyKey: options.idempotencyKey,
    payload: rawPayload,
    command: {
      kind: 'company_contact.update',
      customerId,
      contactId,
      expectedVersion: data.expectedVersion,
      firstName: data.firstName,
      lastName: data.lastName,
      role: data.role,
      email: data.email,
      phone: data.phone,
      changedFields,
    },
    resultProducer: () => ({ status: 200, body: updatedDto }),
  });

  return mutationResult.body;
}

export async function setPrimaryCompanyContact(
  db: D1Database,
  context: AuthenticatedUserContext,
  customerId: string,
  contactId: string,
  rawPayload: unknown,
  options: CustomerMutationOptions,
): Promise<CompanyContactDto> {
  const activeMembership = context.memberships[0];
  if (!activeMembership || activeMembership.status !== 'ACTIVE') {
    throw new CustomerForbiddenError('Aktif üyelik bulunamadı.');
  }
  const agencyId = activeMembership.agencyId;

  // 1. Üst müşteriyi yükle
  const customer = await db
    .prepare('SELECT * FROM customers WHERE id = ? AND agency_id = ?')
    .bind(customerId, agencyId)
    .first<RawCustomerRow>();
  if (!customer) throw new CustomerNotFoundError();

  // 2. Yetkilendirme değerlendirmesi (ÖNCE yetkilendirme - non-disclosure)
  const authz = await evaluateAuthorization(db, {
    context,
    action: 'company_contact.set_primary',
    resource: {
      agencyId: customer.agency_id,
      customerId: customer.id,
      parentAssigneeMembershipId: customer.assignee_membership_id,
    },
  });

  if (authz.decision !== 'ALLOW') {
    throw new CustomerNotFoundError();
  }

  // 3. Yetkili kaydını yükle
  const contact = await db
    .prepare('SELECT * FROM company_contacts WHERE id = ? AND customer_id = ? AND agency_id = ?')
    .bind(contactId, customerId, agencyId)
    .first<RawContactRow>();
  if (!contact) throw new ContactNotFoundError();

  const parsed = VersionOnlySchema.safeParse(rawPayload);
  if (!parsed.success) {
    const details: Record<string, string> = {};
    for (const issue of parsed.error.issues) {
      details[issue.path.join('.')] = issue.message;
    }
    throw new ValidationError('Geçersiz versiyon bilgisi', details);
  }

  const now = new Date().toISOString();
  const nextVersion = parsed.data.expectedVersion + 1;
  const command = {
    kind: 'company_contact.set_primary' as const,
    customerId,
    contactId,
    expectedVersion: parsed.data.expectedVersion,
  };
  const completedReplay = await replayCompletedCustomerDomainCommand<CompanyContactDto>({
    db,
    agencyId,
    actorUserId: context.userId,
    actorMembershipId: activeMembership.id,
    actorIdentityId: context.identityId,
    idempotencyKey: options.idempotencyKey,
    payload: rawPayload,
    command,
  });
  if (completedReplay) return completedReplay.body;

  // First executions still require an active contact.
  if (contact.status !== 'ACTIVE') {
    throw new DomainConstraintViolationError(
      'INACTIVE_CONTACT_CANNOT_BE_PRIMARY',
      'Pasif yetkili birincil kişi yapılamaz.',
    );
  }

  const updatedDto: CompanyContactDto = {
    id: contact.id,
    agencyId: contact.agency_id,
    customerId: contact.customer_id,
    firstName: contact.first_name,
    lastName: contact.last_name,
    role: contact.role,
    email: contact.email,
    phone: contact.phone,
    isPrimary: true,
    status: 'ACTIVE',
    version: nextVersion,
    createdAt: contact.created_at,
    updatedAt: now,
  };

  const mutationResult = await executeCustomerDomainCommand({
    db,
    agencyId,
    actorUserId: context.userId,
    actorMembershipId: activeMembership.id,
    actorIdentityId: context.identityId,
    expectedPermissionVersion: activeMembership.permissionVersion,
    correlationId: options.correlationId,
    idempotencyKey: options.idempotencyKey,
    payload: rawPayload,
    command,
    resultProducer: () => ({ status: 200, body: updatedDto }),
  });

  return mutationResult.body;
}

export async function deactivateCompanyContact(
  db: D1Database,
  context: AuthenticatedUserContext,
  customerId: string,
  contactId: string,
  rawPayload: unknown,
  options: CustomerMutationOptions,
): Promise<CompanyContactDto> {
  const activeMembership = context.memberships[0];
  if (!activeMembership || activeMembership.status !== 'ACTIVE') {
    throw new CustomerForbiddenError('Aktif üyelik bulunamadı.');
  }
  const agencyId = activeMembership.agencyId;

  // 1. Üst müşteriyi yükle
  const customer = await db
    .prepare('SELECT * FROM customers WHERE id = ? AND agency_id = ?')
    .bind(customerId, agencyId)
    .first<RawCustomerRow>();
  if (!customer) throw new CustomerNotFoundError();

  // 2. Yetkilendirme değerlendirmesi (ÖNCE yetkilendirme - non-disclosure)
  const authz = await evaluateAuthorization(db, {
    context,
    action: 'company_contact.deactivate',
    resource: {
      agencyId: customer.agency_id,
      customerId: customer.id,
      parentAssigneeMembershipId: customer.assignee_membership_id,
    },
  });

  if (authz.decision !== 'ALLOW') {
    throw new CustomerNotFoundError();
  }

  // 3. Yetkili kaydını yükle
  const contact = await db
    .prepare('SELECT * FROM company_contacts WHERE id = ? AND customer_id = ? AND agency_id = ?')
    .bind(contactId, customerId, agencyId)
    .first<RawContactRow>();
  if (!contact) throw new ContactNotFoundError();

  const parsed = VersionOnlySchema.safeParse(rawPayload);
  if (!parsed.success) {
    const details: Record<string, string> = {};
    for (const issue of parsed.error.issues) {
      details[issue.path.join('.')] = issue.message;
    }
    throw new ValidationError('Geçersiz versiyon bilgisi', details);
  }

  const now = new Date().toISOString();
  const nextVersion = parsed.data.expectedVersion + 1;
  const command = {
    kind: 'company_contact.deactivate' as const,
    customerId,
    contactId,
    expectedVersion: parsed.data.expectedVersion,
  };
  const completedReplay = await replayCompletedCustomerDomainCommand<CompanyContactDto>({
    db,
    agencyId,
    actorUserId: context.userId,
    actorMembershipId: activeMembership.id,
    actorIdentityId: context.identityId,
    idempotencyKey: options.idempotencyKey,
    payload: rawPayload,
    command,
  });
  if (completedReplay) return completedReplay.body;

  // First executions still reject contacts already made inactive.
  if (contact.status === 'INACTIVE') {
    throw new DomainConstraintViolationError(
      'CONTACT_ALREADY_INACTIVE',
      'Yetkili zaten pasif durumda.',
    );
  }

  const updatedDto: CompanyContactDto = {
    id: contact.id,
    agencyId: contact.agency_id,
    customerId: contact.customer_id,
    firstName: contact.first_name,
    lastName: contact.last_name,
    role: contact.role,
    email: contact.email,
    phone: contact.phone,
    isPrimary: false,
    status: 'INACTIVE',
    version: nextVersion,
    createdAt: contact.created_at,
    updatedAt: now,
  };

  const mutationResult = await executeCustomerDomainCommand({
    db,
    agencyId,
    actorUserId: context.userId,
    actorMembershipId: activeMembership.id,
    actorIdentityId: context.identityId,
    expectedPermissionVersion: activeMembership.permissionVersion,
    correlationId: options.correlationId,
    idempotencyKey: options.idempotencyKey,
    payload: rawPayload,
    command,
    resultProducer: () => ({ status: 200, body: updatedDto }),
  });

  return mutationResult.body;
}

// ---------------------- M2-T02 HASSAS KİMLİK, ATAMA VE HARİCİ REFERANS HİZMETLERİ ----------------------

export async function getCustomerIdentity(
  db: D1Database,
  context: AuthenticatedUserContext,
  customerId: string,
  cryptoConfig: IdentityCryptoConfig,
): Promise<CustomerIdentityRevealDto> {
  const activeMembership = context.memberships[0];
  if (!activeMembership || activeMembership.status !== 'ACTIVE') {
    throw new CustomerForbiddenError('Aktif üyelik bulunamadı.');
  }
  const agencyId = activeMembership.agencyId;

  const existing = await db
    .prepare('SELECT * FROM customers WHERE id = ? AND agency_id = ?')
    .bind(customerId, agencyId)
    .first<RawCustomerRow>();

  if (!existing) {
    throw new CustomerNotFoundError();
  }

  const authz = await evaluateAuthorization(db, {
    context,
    action: 'customer.identity.read',
    resource: {
      agencyId: existing.agency_id,
      id: existing.id,
      assigneeMembershipId: existing.assignee_membership_id,
    },
  });

  if (authz.decision !== 'ALLOW') {
    throw new CustomerForbiddenError('Kimlik bilgilerini görüntüleme yetkiniz bulunmamaktadır.');
  }

  if (
    !existing.identity_ciphertext ||
    !existing.identity_iv ||
    !existing.identity_tag ||
    !existing.identity_type ||
    existing.identity_key_version === null ||
    existing.identity_key_version === undefined
  ) {
    throw new CustomerNotFoundError();
  }

  const identityValue = await decryptIdentity(
    {
      ciphertext: existing.identity_ciphertext,
      iv: existing.identity_iv,
      tag: existing.identity_tag,
      keyVersion: existing.identity_key_version,
    },
    cryptoConfig,
  );

  return {
    customerId: existing.id,
    identityType: existing.identity_type as 'TCKN' | 'VKN',
    identityValue,
  };
}

export async function updateCustomerIdentity(
  db: D1Database,
  context: AuthenticatedUserContext,
  customerId: string,
  rawPayload: unknown,
  options: CustomerMutationOptions,
  cryptoConfig: IdentityCryptoConfig,
): Promise<{ customerId: string; hasIdentity: boolean; identityType: 'TCKN' | 'VKN' | null }> {
  const activeMembership = context.memberships[0];
  if (!activeMembership || activeMembership.status !== 'ACTIVE') {
    throw new CustomerForbiddenError('Aktif üyelik bulunamadı.');
  }
  const agencyId = activeMembership.agencyId;

  const parsed = UpdateIdentitySchema.safeParse(rawPayload);
  if (!parsed.success) {
    const details: Record<string, string> = {};
    for (const issue of parsed.error.issues) {
      details[issue.path.join('.')] = issue.message;
    }
    throw new ValidationError('Geçersiz kimlik güncelleme verisi', details);
  }
  const data = parsed.data;

  const existing = await db
    .prepare('SELECT * FROM customers WHERE id = ? AND agency_id = ?')
    .bind(customerId, agencyId)
    .first<RawCustomerRow>();

  if (!existing) {
    throw new CustomerNotFoundError();
  }

  const authz = await evaluateAuthorization(db, {
    context,
    action: 'customer.identity.update',
    resource: {
      agencyId: existing.agency_id,
      id: existing.id,
      assigneeMembershipId: existing.assignee_membership_id,
    },
  });

  if (authz.decision !== 'ALLOW') {
    throw new CustomerForbiddenError('Kimlik güncelleme yetkiniz bulunmamaktadır.');
  }

  if ('clear' in data && data.clear) {
    const surrogatePayload = {
      customerId: existing.id,
      expectedVersion: data.expectedVersion,
      op: 'clear',
    };

    const mutationResult = await executeCustomerDomainCommand({
      db,
      agencyId,
      actorUserId: context.userId,
      actorMembershipId: activeMembership.id,
      actorIdentityId: context.identityId,
      expectedPermissionVersion: activeMembership.permissionVersion,
      correlationId: options.correlationId,
      idempotencyKey: options.idempotencyKey,
      payload: surrogatePayload,
      command: {
        kind: 'customer.identity.update',
        customerId: existing.id,
        expectedVersion: data.expectedVersion,
        identityType: null,
        identityCiphertext: null,
        identityIv: null,
        identityTag: null,
        identitySearchHash: null,
        identityKeyVersion: null,
      },
      resultProducer: () => ({
        status: 200,
        body: {
          customerId: existing.id,
          hasIdentity: false,
          identityType: null,
        },
      }),
    });
    return mutationResult.body;
  }

  // Set identity
  const { identityType, identityValue } = data as {
    expectedVersion: number;
    identityType: 'TCKN' | 'VKN';
    identityValue: string;
  };
  if (!validateIdentityFormat(identityType, identityValue)) {
    throw new ValidationError(
      identityType === 'TCKN'
        ? 'TCKN 11 haneli sayısal değer olmalıdır.'
        : 'VKN 10 haneli sayısal değer olmalıdır.',
      { identityValue: 'Geçersiz kimlik formatı' },
    );
  }

  if (existing.type === 'INDIVIDUAL' && identityType !== 'TCKN') {
    throw new ValidationError('Bireysel müşteriler yalnızca TCKN tipi kimlik alabilir.');
  }
  if (existing.type === 'COMPANY' && identityType !== 'VKN') {
    throw new ValidationError('Tüzel müşteriler yalnızca VKN tipi kimlik alabilir.');
  }

  const encrypted = await encryptIdentity(identityValue, cryptoConfig);

  const surrogatePayload = {
    customerId: existing.id,
    expectedVersion: data.expectedVersion,
    op: 'set',
    identityType,
    searchHash: encrypted.searchHash,
  };

  const mutationResult = await executeCustomerDomainCommand({
    db,
    agencyId,
    actorUserId: context.userId,
    actorMembershipId: activeMembership.id,
    actorIdentityId: context.identityId,
    expectedPermissionVersion: activeMembership.permissionVersion,
    correlationId: options.correlationId,
    idempotencyKey: options.idempotencyKey,
    payload: surrogatePayload,
    command: {
      kind: 'customer.identity.update',
      customerId: existing.id,
      expectedVersion: data.expectedVersion,
      identityType,
      identityCiphertext: encrypted.ciphertext,
      identityIv: encrypted.iv,
      identityTag: encrypted.tag,
      identitySearchHash: encrypted.searchHash,
      identityKeyVersion: encrypted.keyVersion,
    },
    resultProducer: () => ({
      status: 200,
      body: {
        customerId: existing.id,
        hasIdentity: true,
        identityType,
      },
    }),
  });

  return mutationResult.body;
}

export async function searchSensitiveCustomers(
  db: D1Database,
  context: AuthenticatedUserContext,
  rawPayload: unknown,
  cryptoConfig: IdentityCryptoConfig,
): Promise<CustomerDto[]> {
  const activeMembership = context.memberships[0];
  if (!activeMembership || activeMembership.status !== 'ACTIVE') {
    throw new CustomerForbiddenError('Aktif üyelik bulunamadı.');
  }
  const agencyId = activeMembership.agencyId;

  const parsed = SearchSensitiveCustomerSchema.safeParse(rawPayload);
  if (!parsed.success) {
    const details: Record<string, string> = {};
    for (const issue of parsed.error.issues) {
      details[issue.path.join('.')] = issue.message;
    }
    throw new ValidationError('Geçersiz arama parametreleri', details);
  }
  const { identityType, identityValue } = parsed.data;

  if (!validateIdentityFormat(identityType, identityValue)) {
    throw new ValidationError(
      identityType === 'TCKN'
        ? 'TCKN 11 haneli sayısal değer olmalıdır.'
        : 'VKN 10 haneli sayısal değer olmalıdır.',
      { identityValue: 'Geçersiz kimlik formatı' },
    );
  }

  const authz = await evaluateAuthorization(db, {
    context,
    action: 'customer.identity.search',
    resource: {
      agencyId,
      isCollection: true,
      assigneeMembershipId: activeMembership.id,
    },
  });

  if (authz.decision !== 'ALLOW') {
    throw new CustomerForbiddenError('Hassas arama yetkiniz bulunmamaktadır.');
  }

  const searchHash = await computeIdentitySearchHash(identityValue, cryptoConfig);

  const isAssignedOnly = authz.effectiveScope === 'ASSIGNED';
  const sql = isAssignedOnly
    ? `SELECT * FROM customers WHERE agency_id = ? AND identity_type = ? AND identity_search_hash = ? AND assignee_membership_id = ?`
    : `SELECT * FROM customers WHERE agency_id = ? AND identity_type = ? AND identity_search_hash = ?`;

  const bindings = isAssignedOnly
    ? [agencyId, identityType, searchHash, activeMembership.id]
    : [agencyId, identityType, searchHash];

  const queryResult = await db
    .prepare(sql)
    .bind(...bindings)
    .all<RawCustomerRow>();
  return (queryResult.results || []).map(toCustomerDto);
}

export async function assignCustomer(
  db: D1Database,
  context: AuthenticatedUserContext,
  customerId: string,
  rawPayload: unknown,
  options: CustomerMutationOptions,
): Promise<CustomerDto> {
  const activeMembership = context.memberships[0];
  if (!activeMembership || activeMembership.status !== 'ACTIVE') {
    throw new CustomerForbiddenError('Aktif üyelik bulunamadı.');
  }
  const agencyId = activeMembership.agencyId;

  const parsed = AssignCustomerSchema.safeParse(rawPayload);
  if (!parsed.success) {
    const details: Record<string, string> = {};
    for (const issue of parsed.error.issues) {
      details[issue.path.join('.')] = issue.message;
    }
    throw new ValidationError('Geçersiz atama parametreleri', details);
  }
  const data = parsed.data;
  const idempotencyPayload = { customerId, ...data };

  const existing = await db
    .prepare('SELECT * FROM customers WHERE id = ? AND agency_id = ?')
    .bind(customerId, agencyId)
    .first<RawCustomerRow>();

  if (!existing) {
    throw new CustomerNotFoundError();
  }
  const authz = await evaluateAuthorization(db, {
    context,
    action: 'customer.assign',
    resource: {
      agencyId: existing.agency_id,
      id: existing.id,
      assigneeMembershipId: existing.assignee_membership_id,
    },
  });

  if (authz.decision !== 'ALLOW') {
    throw new CustomerForbiddenError('Müşteri atama yetkiniz bulunmamaktadır.');
  }

  const command = {
    kind: 'customer.assign' as const,
    customerId: existing.id,
    expectedVersion: data.expectedVersion,
    targetAssigneeMembershipId: data.assigneeMembershipId,
  };
  const completedReplay = await replayCompletedCustomerDomainCommand<CustomerDto>({
    db,
    agencyId,
    actorUserId: context.userId,
    actorMembershipId: activeMembership.id,
    actorIdentityId: context.identityId,
    idempotencyKey: options.idempotencyKey,
    payload: idempotencyPayload,
    command,
  });
  if (completedReplay) return completedReplay.body;

  if (existing.archived_at != null) {
    throw new DomainConstraintViolationError(
      'CUSTOMER_ARCHIVED',
      'Bu müşteri işleme kapalı. Bilgileri yalnızca görüntülenebilir.',
    );
  }

  const nextVersion = data.expectedVersion + 1;
  const now = new Date().toISOString();
  const hasIdentity = Boolean(existing.identity_ciphertext);

  const updatedDto: CustomerDto = {
    id: existing.id,
    agencyId: existing.agency_id,
    type: existing.type as CustomerType,
    displayName: existing.display_name,
    firstName: existing.first_name,
    lastName: existing.last_name,
    companyTitle: existing.company_title,
    email: existing.email,
    phone: existing.phone,
    address: existing.address,
    assigneeMembershipId: data.assigneeMembershipId,
    archivedAt: existing.archived_at,
    archivedByMembershipId: existing.archived_by_membership_id,
    archiveReasonCode: existing.archive_reason_code,
    hasIdentity,
    identityMasked: maskIdentity(hasIdentity),
    version: nextVersion,
    createdAt: existing.created_at,
    updatedAt: now,
  };

  const mutationResult = await executeCustomerDomainCommand({
    db,
    agencyId,
    actorUserId: context.userId,
    actorMembershipId: activeMembership.id,
    actorIdentityId: context.identityId,
    expectedPermissionVersion: activeMembership.permissionVersion,
    correlationId: options.correlationId,
    idempotencyKey: options.idempotencyKey,
    payload: idempotencyPayload,
    command,
    resultProducer: () => ({ status: 200, body: updatedDto }),
  });

  return mutationResult.body;
}

export async function archiveCustomer(
  db: D1Database,
  context: AuthenticatedUserContext,
  customerId: string,
  rawPayload: unknown,
  options: CustomerMutationOptions,
): Promise<CustomerDto> {
  const activeMembership = context.memberships[0];
  if (!activeMembership || activeMembership.status !== 'ACTIVE') {
    throw new CustomerForbiddenError('Aktif üyelik bulunamadı.');
  }
  const parsed = ArchiveCustomerSchema.safeParse(rawPayload);
  if (!parsed.success) {
    const details: Record<string, string> = {};
    for (const issue of parsed.error.issues) details[issue.path.join('.')] = issue.message;
    throw new ValidationError('Geçersiz arşivleme parametreleri', details);
  }
  const data = parsed.data;
  const agencyId = activeMembership.agencyId;
  const payload = { customerId, ...data };
  const existing = await db
    .prepare('SELECT * FROM customers WHERE id = ? AND agency_id = ?')
    .bind(customerId, agencyId)
    .first<RawCustomerRow>();
  if (!existing) throw new CustomerNotFoundError();
  const authz = await evaluateAuthorization(db, {
    context,
    action: 'customer.archive',
    resource: {
      agencyId: existing.agency_id,
      id: existing.id,
      assigneeMembershipId: existing.assignee_membership_id,
    },
  });
  if (authz.decision !== 'ALLOW') {
    throw new CustomerForbiddenError('Müşteri arşivleme yetkiniz bulunmamaktadır.');
  }
  const replay = await replayCompletedCustomerDomainCommand<CustomerDto>({
    db,
    agencyId,
    actorUserId: context.userId,
    actorMembershipId: activeMembership.id,
    actorIdentityId: context.identityId,
    idempotencyKey: options.idempotencyKey,
    payload,
    command: {
      kind: 'customer.archive',
      customerId,
      expectedVersion: data.expectedVersion,
      reasonCode: data.reasonCode,
    },
  });
  if (replay) return replay.body;
  const now = new Date().toISOString();
  const archived: CustomerDto = {
    ...toCustomerDto(existing),
    archivedAt: now,
    archivedByMembershipId: activeMembership.id,
    archiveReasonCode: data.reasonCode,
    version: existing.version + 1,
    updatedAt: now,
  };
  const result = await executeCustomerDomainCommand({
    db,
    agencyId,
    actorUserId: context.userId,
    actorMembershipId: activeMembership.id,
    actorIdentityId: context.identityId,
    expectedPermissionVersion: activeMembership.permissionVersion,
    correlationId: options.correlationId,
    idempotencyKey: options.idempotencyKey,
    payload,
    command: {
      kind: 'customer.archive',
      customerId,
      expectedVersion: data.expectedVersion,
      reasonCode: data.reasonCode,
    },
    resultProducer: () => ({ status: 200, body: archived }),
  });
  return result.body;
}

export async function listCustomerAssignmentOptions(
  db: D1Database,
  context: AuthenticatedUserContext,
  customerId: string,
): Promise<CustomerAssignmentOptionDto[]> {
  const activeMembership = context.memberships[0];
  if (!activeMembership || activeMembership.status !== 'ACTIVE') {
    throw new CustomerForbiddenError('Aktif üyelik bulunamadı.');
  }

  const customer = await db
    .prepare(
      'SELECT id, agency_id, assignee_membership_id FROM customers WHERE id = ? AND agency_id = ?',
    )
    .bind(customerId, activeMembership.agencyId)
    .first<{ id: string; agency_id: string; assignee_membership_id: string }>();
  if (!customer) {
    throw new CustomerNotFoundError();
  }

  const authz = await evaluateAuthorization(db, {
    context,
    action: 'customer.assign',
    resource: {
      agencyId: customer.agency_id,
      id: customer.id,
      assigneeMembershipId: customer.assignee_membership_id,
    },
  });
  if (authz.decision !== 'ALLOW') {
    throw new CustomerForbiddenError('Müşteri atama yetkiniz bulunmamaktadır.');
  }

  const result = await db
    .prepare(
      `SELECT id, invitation_email, type
       FROM agency_memberships
       WHERE agency_id = ? AND status = 'ACTIVE'
       ORDER BY invitation_email ASC, id ASC`,
    )
    .bind(activeMembership.agencyId)
    .all<{ id: string; invitation_email: string; type: 'OWNER' | 'MEMBER' }>();

  return (result.results || []).map((row) => ({
    membershipId: row.id,
    label: row.invitation_email,
    membershipType: row.type,
  }));
}

export async function createExternalReference(
  db: D1Database,
  context: AuthenticatedUserContext,
  customerId: string,
  rawPayload: unknown,
  options: CustomerMutationOptions,
  insurerId?: string,
): Promise<ExternalCustomerReferenceDto> {
  const activeMembership = context.memberships[0];
  if (!activeMembership || activeMembership.status !== 'ACTIVE') {
    throw new CustomerForbiddenError('Aktif üyelik bulunamadı.');
  }
  const agencyId = activeMembership.agencyId;

  const parsed = (
    insurerId
      ? CreateExternalReferenceSchema.extend({ sourceNamespace: z.string().trim().min(1).max(160) })
      : CreateExternalReferenceSchema
  ).safeParse(rawPayload);
  if (!parsed.success) {
    const details: Record<string, string> = {};
    for (const issue of parsed.error.issues) {
      details[issue.path.join('.')] = issue.message;
    }
    throw new ValidationError('Geçersiz harici referans verisi', details);
  }
  const data = parsed.data;
  const idempotencyPayload = { customerId, ...data };

  const existing = await db
    .prepare('SELECT * FROM customers WHERE id = ? AND agency_id = ?')
    .bind(customerId, agencyId)
    .first<RawCustomerRow>();

  if (!existing) {
    throw new CustomerNotFoundError();
  }

  const authz = await evaluateAuthorization(db, {
    context,
    action: 'customer.external_reference.create',
    resource: {
      agencyId: existing.agency_id,
      id: existing.id,
      assigneeMembershipId: existing.assignee_membership_id,
    },
  });

  if (authz.decision !== 'ALLOW') {
    throw new CustomerForbiddenError('Harici referans oluşturma yetkiniz bulunmamaktadır.');
  }

  const completedReplay = await replayCompletedCustomerDomainCommand<ExternalCustomerReferenceDto>({
    db,
    agencyId,
    actorUserId: context.userId,
    actorMembershipId: activeMembership.id,
    actorIdentityId: context.identityId,
    idempotencyKey: options.idempotencyKey,
    payload: idempotencyPayload,
    command: {
      kind: 'customer.external_reference.create',
      customerId: existing.id,
      referenceId: 'replay-target-not-used',
      expectedVersion: data.expectedVersion,
      sourceNamespace: data.sourceNamespace,
      externalKey: data.externalKey,
    },
  });
  if (completedReplay) return completedReplay.body;

  if (insurerId) {
    const insurer = await db
      .prepare("SELECT id FROM insurers WHERE agency_id=? AND id=? AND status='ACTIVE'")
      .bind(agencyId, insurerId)
      .first();
    if (!insurer) throw new ValidationError('Etkin bir sigorta şirketi seçin.', {});
  } else if (data.sourceNamespace.toLowerCase().startsWith('insurer:')) {
    throw new ValidationError('Şirket müşteri numarası için şirket seçimi kullanılmalıdır.', {});
  }
  const previous = insurerId
    ? await db
        .prepare(
          'SELECT id,created_at FROM external_customer_references WHERE agency_id=? AND customer_id=? AND source_namespace=? ORDER BY id LIMIT 2',
        )
        .bind(agencyId, customerId, data.sourceNamespace)
        .all<{ id: string; created_at: string }>()
    : null;
  if (previous && previous.results.length > 1)
    throw new DomainConstraintViolationError(
      'DUPLICATE_EXTERNAL_REFERENCE',
      'Bu şirketin müşteri numaraları kontrol edilmeli.',
    );
  const referenceId = previous?.results[0]?.id ?? crypto.randomUUID();
  const now = new Date().toISOString();

  const refDto: ExternalCustomerReferenceDto = {
    id: referenceId,
    agencyId,
    customerId: existing.id,
    sourceNamespace: data.sourceNamespace,
    externalKey: data.externalKey,
    createdAt: previous?.results[0]?.created_at ?? now,
  };

  const mutationResult = await executeCustomerDomainCommand({
    db,
    agencyId,
    actorUserId: context.userId,
    actorMembershipId: activeMembership.id,
    actorIdentityId: context.identityId,
    expectedPermissionVersion: activeMembership.permissionVersion,
    correlationId: options.correlationId,
    idempotencyKey: options.idempotencyKey,
    payload: idempotencyPayload,
    command: {
      kind: 'customer.external_reference.create',
      customerId: existing.id,
      referenceId,
      expectedVersion: data.expectedVersion,
      sourceNamespace: data.sourceNamespace,
      externalKey: data.externalKey,
      insurerId,
      replaceExisting: !!previous?.results.length,
    },
    resultProducer: () => ({ status: 201, body: refDto }),
  });

  return mutationResult.body;
}

export async function listInsurerCustomerNumbers(
  db: D1Database,
  context: AuthenticatedUserContext,
  customerId: string,
): Promise<InsurerCustomerNumber[]> {
  return readInsurerNumbers(db, context, customerId);
}

export async function listCustomerVehicles(
  db: D1Database,
  context: AuthenticatedUserContext,
  customerId: string,
  after = '',
): Promise<VehiclePage> {
  await getCustomer(db, context, customerId);
  if (after.length > 128) throw new ValidationError('Geçersiz liste konumu.');
  const rows = await db
    .prepare(
      'SELECT id,customer_id,version,status,details_json FROM customer_vehicles WHERE agency_id=? AND customer_id=? AND id>? ORDER BY id LIMIT 51',
    )
    .bind(context.memberships[0]!.agencyId, customerId, after)
    .all<{
      id: string;
      customer_id: string;
      version: number;
      status: 'ACTIVE' | 'INACTIVE';
      details_json: string;
    }>();
  return {
    items: rows.results.slice(0, 50).map((row) => ({
      id: row.id,
      customerId: row.customer_id,
      version: row.version,
      status: row.status,
      details: vehicleFieldsSchema.parse(JSON.parse(row.details_json)),
    })),
    nextCursor: rows.results.length > 50 ? rows.results[49]!.id : null,
  };
}
export async function saveCustomerVehicle(
  db: D1Database,
  context: AuthenticatedUserContext,
  customerId: string,
  vehicleId: string | null,
  raw: unknown,
  options: CustomerMutationOptions,
): Promise<CustomerVehicle> {
  const parsed = z
    .object({
      expectedVersion: z.number().int().min(1),
      expectedVehicleVersion: z.number().int().min(1).optional(),
      details: vehicleFieldsSchema,
      status: z.enum(['ACTIVE', 'INACTIVE']).default('ACTIVE'),
    })
    .strict()
    .safeParse(raw);
  if (!parsed.success || !!vehicleId !== !!parsed.data.expectedVehicleVersion)
    throw new ValidationError('Geçerli araç bilgilerini girin.');
  const data = parsed.data,
    agencyId = context.memberships[0]?.agencyId;
  const customer = await getCustomer(db, context, customerId);
  const authz = await evaluateAuthorization(db, {
    context,
    action: 'customer.update',
    resource: { agencyId, id: customer.id, assigneeMembershipId: customer.assigneeMembershipId },
  });
  if (authz.decision !== 'ALLOW') throw new CustomerForbiddenError();
  const command = {
    kind: 'customer.vehicle.save' as const,
    customerId,
    expectedVersion: data.expectedVersion,
    vehicleId: vehicleId ?? crypto.randomUUID(),
    expectedVehicleVersion: data.expectedVehicleVersion ?? null,
    details: data.details,
    status: data.status,
  };
  const payload = { kind: 'vehicle.save', customerId, vehicleId, ...data };
  const active = context.memberships[0]!;
  const replay = await replayCompletedCustomerDomainCommand<CustomerVehicle>({
    db,
    agencyId: active.agencyId,
    actorUserId: context.userId,
    actorMembershipId: active.id,
    actorIdentityId: context.identityId,
    idempotencyKey: options.idempotencyKey,
    payload,
    command,
  });
  if (replay) return replay.body;
  if (
    (data.details.modelYear ?? 0) >
      Number(
        new Intl.DateTimeFormat('en', { timeZone: 'Europe/Istanbul', year: 'numeric' }).format(
          new Date(),
        ),
      ) +
        2 ||
    (data.details.plate !== null && (normalizePlate(data.details.plate)?.length ?? 0) < 2)
  )
    throw new ValidationError('Plaka veya model yılını kontrol edin.');
  const dto: CustomerVehicle = {
    id: command.vehicleId,
    customerId,
    details: data.details,
    status: data.status,
    version: (data.expectedVehicleVersion ?? 0) + 1,
  };
  return (
    await executeCustomerDomainCommand({
      db,
      agencyId: active.agencyId,
      actorUserId: context.userId,
      actorMembershipId: active.id,
      actorIdentityId: context.identityId,
      expectedPermissionVersion: active.permissionVersion,
      correlationId: options.correlationId,
      idempotencyKey: options.idempotencyKey,
      payload,
      command,
      resultProducer: () => ({ status: vehicleId ? 200 : 201, body: dto }),
    })
  ).body;
}

async function readInsurerNumbers(
  db: D1Database,
  context: AuthenticatedUserContext,
  customerId: string,
): Promise<InsurerCustomerNumber[]> {
  // The existing reader enforces the customer's live agency/ASSIGNED read scope.
  await getCustomer(db, context, customerId);
  const agencyId = context.memberships[0]!.agencyId;
  const rows = await db
    .prepare(
      `SELECT i.id AS insurerId,i.name AS insurerName,r.external_key AS customerNumber
    FROM external_customer_references r JOIN insurers i
      ON i.agency_id=r.agency_id AND r.source_namespace='insurer:'||i.id
    WHERE r.agency_id=? AND r.customer_id=? ORDER BY i.name,i.id,r.id LIMIT 201`,
    )
    .bind(agencyId, customerId)
    .all<InsurerCustomerNumber>();
  if (rows.results.length > 200)
    throw new ValidationError(
      'Şirket müşteri numaraları kontrol edilmeli: liste sınırı aşıldı.',
      {},
    );
  return rows.results;
}

export async function listInsurerNumberOptions(
  db: D1Database,
  context: AuthenticatedUserContext,
  customerId: string,
  after: string,
) {
  await getCustomer(db, context, customerId);
  if (after.length > 128) throw new ValidationError('Geçersiz liste konumu.', {});
  const rows = await db
    .prepare(
      "SELECT id,name FROM insurers WHERE agency_id=? AND status='ACTIVE' AND id>? ORDER BY id LIMIT 51",
    )
    .bind(context.memberships[0]!.agencyId, after)
    .all<{ id: string; name: string }>();
  return {
    items: rows.results.slice(0, 50),
    nextCursor: rows.results.length > 50 ? rows.results[49]!.id : null,
  };
}

export async function setInsurerCustomerNumber(
  db: D1Database,
  context: AuthenticatedUserContext,
  customerId: string,
  insurerId: string,
  raw: unknown,
  options: CustomerMutationOptions,
) {
  const parsed = z
    .object({
      expectedVersion: z.number().int().min(1),
      customerNumber: z
        .string()
        .trim()
        .min(1)
        .max(100)
        .refine((value) =>
          [...value].every(
            (character) => character.charCodeAt(0) >= 32 && character.charCodeAt(0) !== 127,
          ),
        ),
    })
    .strict()
    .safeParse(raw);
  if (!parsed.success || !/^[a-zA-Z0-9_-]{1,128}$/.test(insurerId))
    throw new ValidationError('Geçerli şirket ve müşteri numarası girin.', {});
  return createExternalReference(
    db,
    context,
    customerId,
    {
      expectedVersion: parsed.data.expectedVersion,
      sourceNamespace: insurerNumberNamespace(insurerId),
      externalKey: parsed.data.customerNumber,
    },
    options,
    insurerId,
  );
}

export async function listExternalReferences(
  db: D1Database,
  context: AuthenticatedUserContext,
  customerId: string,
): Promise<ExternalCustomerReferenceDto[]> {
  const activeMembership = context.memberships[0];
  if (!activeMembership || activeMembership.status !== 'ACTIVE') {
    throw new CustomerForbiddenError('Aktif üyelik bulunamadı.');
  }
  const agencyId = activeMembership.agencyId;

  const existing = await db
    .prepare('SELECT * FROM customers WHERE id = ? AND agency_id = ?')
    .bind(customerId, agencyId)
    .first<RawCustomerRow>();

  if (!existing) {
    throw new CustomerNotFoundError();
  }

  const authz = await evaluateAuthorization(db, {
    context,
    action: 'customer.read',
    resource: {
      agencyId: existing.agency_id,
      id: existing.id,
      assigneeMembershipId: existing.assignee_membership_id,
    },
  });

  if (authz.decision !== 'ALLOW') {
    throw new CustomerNotFoundError();
  }

  const queryResult = await db
    .prepare(
      `SELECT id, agency_id, customer_id, source_namespace, external_key, created_at
       FROM external_customer_references
       WHERE agency_id = ? AND customer_id = ?
       ORDER BY created_at DESC`,
    )
    .bind(agencyId, customerId)
    .all<{
      id: string;
      agency_id: string;
      customer_id: string;
      source_namespace: string;
      external_key: string;
      created_at: string;
    }>();

  return (queryResult.results || []).map((r) => ({
    id: r.id,
    agencyId: r.agency_id,
    customerId: r.customer_id,
    sourceNamespace: r.source_namespace,
    externalKey: r.external_key,
    createdAt: r.created_at,
  }));
}
import {
  customerIdsMatchingSql,
  customerSearchTokens,
  CustomerSearchTermError,
} from './search-terms';
