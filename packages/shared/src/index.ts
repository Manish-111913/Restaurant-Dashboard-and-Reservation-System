/**
 * Request schemas and shared types used by both the API and the web app.
 * Server-only rules (booking window, authorization, money maths) live in the API.
 */
import { z } from 'zod';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
/** Positive amount with at most 2 decimals, below 10^10 (fits NUMERIC(12,2)). */
const MONEY_RE = /^(0|[1-9]\d{0,9})(\.\d{1,2})?$/;

export const localDate = z.string().regex(DATE_RE, 'Expected date as YYYY-MM-DD');
export const localTime = z.string().regex(TIME_RE, 'Expected time as HH:mm');
export const moneyString = z.string().regex(MONEY_RE, 'Expected an amount with at most 2 decimals');
export const idParam = z.coerce.number().int().positive();

export const emailSchema = z
  .string()
  .trim()
  .min(3)
  .max(254)
  .email('Enter a valid email address')
  .transform((v) => v.toLowerCase());
export const passwordSchema = z.string().min(8, 'At least 8 characters').max(128);

// ---------- Auth ----------
export const registerSchema = z.strictObject({
  email: emailSchema,
  password: passwordSchema,
  fullName: z.string().trim().min(2).max(100),
  phone: z
    .string()
    .trim()
    .regex(/^\+?[0-9 ()-]{7,20}$/, 'Enter a valid phone number')
    .optional(),
});
export type RegisterInput = z.infer<typeof registerSchema>;

/** First-run setup: creates the first admin. Only accepted while no admin exists, with the server's setup code. */
export const setupSchema = z.strictObject({
  setupCode: z.string().trim().min(1, 'Enter the setup code').max(64),
  email: emailSchema,
  password: passwordSchema,
  fullName: z.string().trim().min(2).max(100),
});
export type SetupInput = z.infer<typeof setupSchema>;

export const loginSchema = z.strictObject({
  email: emailSchema,
  password: z.string().min(1).max(128),
});
export type LoginInput = z.infer<typeof loginSchema>;

// ---------- Reservations ----------
export const partySizeSchema = z.coerce.number().int().positive().max(100);

export const availabilityQuerySchema = z.strictObject({
  date: localDate,
  time: localTime,
  partySize: partySizeSchema,
  excludeReservationId: idParam.optional(),
});
export type AvailabilityQuery = z.infer<typeof availabilityQuerySchema>;

export const createReservationSchema = z.strictObject({
  tableId: z.number().int().positive(),
  date: localDate,
  time: localTime,
  partySize: z.number().int().positive().max(100),
});
export type CreateReservationInput = z.infer<typeof createReservationSchema>;

export const modifyReservationSchema = z
  .strictObject({
    tableId: z.number().int().positive().optional(),
    date: localDate.optional(),
    time: localTime.optional(),
    partySize: z.number().int().positive().max(100).optional(),
  })
  .refine((v) => Object.values(v).some((x) => x !== undefined), 'Provide at least one change')
  .refine((v) => (v.date === undefined) === (v.time === undefined), 'Provide date and time together');
export type ModifyReservationInput = z.infer<typeof modifyReservationSchema>;

export const reservationListQuerySchema = z.strictObject({
  from: localDate.optional(),
  to: localDate.optional(),
  status: z.enum(['CONFIRMED', 'CANCELLED']).optional(),
  tableId: idParam.optional(),
});

// ---------- Bills ----------
/** A free-text line (admins only): name and price typed in. */
export const billItemSchema = z.strictObject({
  name: z.string().trim().min(1).max(120),
  quantity: z.number().int().positive().max(1000),
  unitPrice: moneyString.refine((v) => Number(v) > 0, 'Unit price must be positive'),
});
/** A line from the menu: the server looks up the current name and price and snapshots them. */
export const billMenuLineSchema = z.strictObject({
  menuItemId: z.number().int().positive(),
  quantity: z.number().int().positive().max(1000),
});
export const createBillSchema = z.strictObject({
  tableId: z.number().int().positive(),
  reservationId: z.number().int().positive().optional(),
  items: z
    .array(z.union([billMenuLineSchema, billItemSchema]))
    .min(1)
    .max(100),
});
export type CreateBillInput = z.infer<typeof createBillSchema>;

export const voidBillSchema = z.strictObject({
  reason: z.string().trim().min(3).max(500),
});

export const PAYMENT_METHODS = ['CASH', 'CARD', 'QR'] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];
/** Staff record a cash or card payment; QR payments come from the guest's pay page. */
export const payBillSchema = z.strictObject({
  method: z.enum(['CASH', 'CARD']).default('CASH'),
});

// ---------- Menu ----------
export const menuItemSchema = z.strictObject({
  name: z.string().trim().min(1).max(120),
  category: z.string().trim().min(1).max(40),
  price: moneyString.refine((v) => Number(v) > 0, 'Price must be positive'),
});
export const updateMenuItemSchema = menuItemSchema.partial().extend({ isActive: z.boolean().optional() });

// ---------- Dine-in service ----------
/** Guest service state on a confirmed reservation. */
export type ServiceState = 'BOOKED' | 'SEATED' | 'COMPLETED' | 'NO_SHOW';

export const billListQuerySchema = z.strictObject({
  year: z.coerce.number().int().min(2000).max(2100).optional(),
  month: z.coerce.number().int().min(1).max(12).optional(),
  status: z.enum(['UNPAID', 'PAID', 'VOIDED']).optional(),
  tableId: idParam.optional(),
  waiterId: idParam.optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
});

// ---------- Tables, assignments, staff ----------
export const areaSchema = z.string().trim().min(1).max(40);
export const createTableSchema = z.strictObject({
  tableNumber: z.number().int().positive().max(999),
  name: z.string().trim().min(1).max(40),
  capacity: z.number().int().min(1).max(20),
  area: areaSchema.optional(),
  waiterId: z.number().int().positive(),
});
export const updateTableSchema = z
  .strictObject({
    name: z.string().trim().min(1).max(40).optional(),
    capacity: z.number().int().min(1).max(20).optional(),
    area: areaSchema.optional(),
  })
  .refine((v) => v.name !== undefined || v.capacity !== undefined || v.area !== undefined, 'Provide at least one change');
export const activateTableSchema = z.strictObject({ waiterId: z.number().int().positive() });
export const deactivateTableSchema = z.strictObject({ expectedVersion: z.number().int().positive() });

export const createAssignmentSchema = z.strictObject({
  waiterId: z.number().int().positive(),
  /** ISO timestamp with offset; omitted = now. Must not be in the past. */
  effectiveFrom: z.iso.datetime({ offset: true }).optional(),
  expectedVersion: z.number().int().positive(),
});
export const cancelAssignmentSchema = z.strictObject({ expectedVersion: z.number().int().positive() });
export const swapAssignmentsSchema = z.strictObject({
  tableAId: z.number().int().positive(),
  tableBId: z.number().int().positive(),
  effectiveFrom: z.iso.datetime({ offset: true }).optional(),
  expectedVersionA: z.number().int().positive(),
  expectedVersionB: z.number().int().positive(),
});

export const createStaffSchema = z.strictObject({
  email: emailSchema,
  password: passwordSchema,
  fullName: z.string().trim().min(2).max(100),
  phone: z
    .string()
    .trim()
    .regex(/^\+?[0-9 ()-]{7,20}$/)
    .optional(),
  role: z.enum(['WAITER', 'ADMIN']),
});

export const updateSettingsSchema = z
  .strictObject({
    defaultDurationMinutes: z.number().int().min(30).max(360).multipleOf(15).optional(),
    taxRatePercent: z
      .string()
      .regex(/^\d{1,2}(\.\d{1,2})?$|^100(\.0{1,2})?$/, 'Expected a percentage with at most 2 decimals')
      .optional(),
  })
  .refine((v) => Object.values(v).some((x) => x !== undefined), 'Provide at least one change');

export const monthQuerySchema = z.strictObject({
  year: z.coerce.number().int().min(2000).max(2100),
  month: z.coerce.number().int().min(1).max(12),
});

// ---------- Service shifts ----------
/** Bookings starting before 16:00 restaurant time are Lunch; from 16:00 they are Dinner. */
export const DINNER_STARTS_AT = '16:00';
export type Shift = 'LUNCH' | 'DINNER';
export const shiftOf = (hhmm: string): Shift => (hhmm < DINNER_STARTS_AT ? 'LUNCH' : 'DINNER');

export const dayAvailabilityQuerySchema = z.strictObject({
  date: localDate,
  partySize: partySizeSchema,
  excludeReservationId: idParam.optional(),
});

export const floorQuerySchema = z.strictObject({
  at: z.iso.datetime({ offset: true }).optional(),
});

// ---------- Webhooks ----------
export const WEBHOOK_EVENTS = [
  'reservation.confirmed',
  'reservation.changed',
  'reservation.cancelled',
  'bill.created',
  'bill.paid',
  'bill.voided',
  'bill.unpaid_overdue',
  'forecast.high_load',
] as const;
export type WebhookEventType = (typeof WEBHOOK_EVENTS)[number] | 'webhook.test';

const webhookUrl = z
  .string()
  .trim()
  .max(500)
  .regex(/^https?:\/\/[^\s/$.?#][^\s]*$/i, 'Enter an http(s) URL');
export const createWebhookSchema = z.strictObject({
  name: z.string().trim().min(1).max(80),
  url: webhookUrl,
  events: z.array(z.enum(WEBHOOK_EVENTS)).min(1).max(WEBHOOK_EVENTS.length),
});
export const updateWebhookSchema = z
  .strictObject({
    name: z.string().trim().min(1).max(80).optional(),
    url: webhookUrl.optional(),
    events: z.array(z.enum(WEBHOOK_EVENTS)).min(1).max(WEBHOOK_EVENTS.length).optional(),
    isActive: z.boolean().optional(),
  })
  .refine((v) => Object.values(v).some((x) => x !== undefined), 'Provide at least one change');
export const deliveryListQuerySchema = z.strictObject({
  status: z.enum(['PENDING', 'SENT', 'FAILED']).optional(),
  endpointId: idParam.optional(),
});

// ---------- Automation ----------
export const AUTOMATION_KEYS = ['GUEST_REMINDER', 'DAILY_DIGEST', 'HIGH_LOAD_ALERT', 'UNPAID_BILL_ALERT'] as const;
export type AutomationKey = (typeof AUTOMATION_KEYS)[number];
export const automationConfigSchemas = {
  GUEST_REMINDER: z.strictObject({ hoursBefore: z.number().int().min(1).max(72) }),
  DAILY_DIGEST: z.strictObject({ sendAt: localTime }),
  HIGH_LOAD_ALERT: z.strictObject({
    utilizationPercent: z.number().int().min(30).max(150),
    daysAhead: z.number().int().min(1).max(14),
  }),
  UNPAID_BILL_ALERT: z.strictObject({ afterHours: z.number().int().min(1).max(72) }),
} satisfies Record<AutomationKey, z.ZodType>;
export const updateAutomationSchema = z
  .strictObject({
    enabled: z.boolean().optional(),
    config: z.record(z.string(), z.unknown()).optional(),
  })
  .refine((v) => v.enabled !== undefined || v.config !== undefined, 'Provide at least one change');

// ---------- Shared response types ----------
export type Role = 'ADMIN' | 'WAITER' | 'CUSTOMER';
export type ReservationDisplayState = 'UPCOMING' | 'IN_PROGRESS' | 'PAST' | 'CANCELLED';

export interface ApiErrorBody {
  error: { code: string; message: string; requestId?: string; details?: unknown };
}

export interface PublicConfig {
  /** True until the first admin account exists: the UI then shows the setup page. */
  setupRequired: boolean;
  /** True when the demo seed was loaded (the login page then offers the demo accounts). */
  demoAccounts: boolean;
  timezone: string;
  currency: string;
  openingTime: string;
  closingTime: string;
  slotMinutes: number;
  defaultDurationMinutes: number;
  minLeadMinutes: number;
  maxAdvanceDays: number;
  maxPartySize: number;
  taxRatePercent: string;
}
export interface IntelligencePanel {
  key: string;
  title: string;
  summary: string;
  columns: string[];
  rows: string[][];
}

export interface RestaurantIntelligence {
  asOf: string;
  panels: IntelligencePanel[];
  alerts: string[];
}

export interface ServiceEstimate {
  adjustment: { reason: string; parties: number } | null;
  baseline: number;
  validationError: number | null;
  assigned: number;
  peakBooked: number;
  peakTime: string;
  arrivalEstimate: number;
  salesEvidence: boolean;
}

export type PlanStatus = 'accepted' | 'dismissed' | 'completed' | 'open';
export interface OutlookPlan {
  actions: Array<{ id: string; title: string; detail: string; severity: string; status: PlanStatus }>;
  accuracy: Array<{ week: string; predicted: number; actual: number; meanError: number; days: number }>;
}
