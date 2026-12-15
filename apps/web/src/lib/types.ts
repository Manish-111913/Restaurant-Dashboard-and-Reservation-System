import type { PaymentMethod, ReservationDisplayState, ServiceState } from '@rr/shared';

export interface Reservation {
  id: number;
  tableId: number;
  tableName: string;
  tableNumber: number;
  partySize: number;
  date: string;
  time: string;
  endTime: string;
  startsAt: string;
  endsAt: string;
  durationMinutes: number;
  status: 'CONFIRMED' | 'CANCELLED';
  displayState: ReservationDisplayState;
  cancelledAt: string | null;
  serviceState: ServiceState;
  seatedAt: string | null;
  leftAt: string | null;
  noShowAt: string | null;
  createdAt: string;
  version: number;
  customer?: { id?: number; fullName: string; email?: string; phone?: string | null };
}

export interface AvailableTable {
  id: number;
  tableNumber: number;
  name: string;
  capacity: number;
  area: string;
  recommended: boolean;
}
export interface Availability {
  date: string;
  time: string;
  partySize: number;
  durationMinutes: number;
  startsAt: string;
  endsAt: string;
  tables: AvailableTable[];
}

export interface BillItem {
  lineNo: number;
  name: string;
  quantity: number;
  unitPrice: string;
  lineTotal: string;
  menuItemId?: number | null;
}
export interface Bill {
  id: number;
  billNumber: string;
  table: { id: number; name: string; tableNumber: number };
  waiter: { id: number; fullName: string };
  reservationId: number | null;
  issuedAt: string;
  subtotal: string;
  taxRatePercent: string;
  taxAmount: string;
  totalAmount: string;
  status: 'UNPAID' | 'PAID' | 'VOIDED';
  paidAt: string | null;
  paymentMethod: PaymentMethod | null;
  voidedAt: string | null;
  voidReason: string | null;
  /** Present only while the bill is UNPAID: the guest's pay link token (shown as a QR code). */
  payToken: string | null;
  items?: BillItem[];
}

export interface MenuItem {
  id: number;
  name: string;
  category: string;
  price: string;
  isActive: boolean;
}

/** What the public pay page shows (no staff or guest details). */
export interface PublicBill {
  billNumber: string;
  tableName: string;
  issuedAt: string;
  items: Array<{ name: string; quantity: number; unitPrice: string; lineTotal: string }>;
  subtotal: string;
  taxRatePercent: string;
  taxAmount: string;
  totalAmount: string;
  status: 'UNPAID' | 'PAID' | 'VOIDED';
  paidAt: string | null;
  paymentMethod: PaymentMethod | null;
}

export interface AdminTable {
  id: number;
  tableNumber: number;
  name: string;
  capacity: number;
  area: string;
  isActive: boolean;
  version: number;
  currentWaiter: { id: number; fullName: string } | null;
  nextChange: { at: string; waiterName: string } | null;
  upcomingReservations: number;
}

export interface Assignment {
  id: number;
  waiterId: number;
  waiterName: string;
  waiterActive: boolean;
  effectiveFrom: string;
  effectiveTo: string | null;
  state: 'PAST' | 'CURRENT' | 'SCHEDULED';
}

export interface StaffMember {
  id: number;
  email: string;
  fullName: string;
  phone: string | null;
  role: 'ADMIN' | 'WAITER';
  isActive: boolean;
  createdAt: string;
  currentTableCount: number | null;
  workloadWarning: boolean;
}

export interface Notification {
  id: number;
  reservationId: number | null;
  eventType: string;
  title: string;
  body: string;
  read: boolean;
  createdAt: string;
}

export interface OutboxEmail {
  id: number;
  eventType: string;
  recipient: string;
  subject: string;
  status: 'PENDING' | 'SENT' | 'FAILED';
  attempts: number;
  lifetimeAttempts: number;
  manualRetryCount: number;
  nextAttemptAt: string | null;
  lastAttemptAt: string | null;
  lastError: string | null;
  sentAt: string | null;
  createdAt: string;
  history: Array<{ attemptNo: number; succeeded: boolean; error: string | null; finishedAt: string }>;
}

export interface MonthlyReport {
  period: { year: number; month: number; timezone: string; firstDay: string; lastDay: string; days: number; currency: string };
  definitions: Record<string, string>;
  kpis: {
    netSales: string;
    taxCollected: string;
    grossCollections: string;
    bills: Record<'PAID' | 'UNPAID' | 'VOIDED' | 'total', { count: number; value: string }>;
    confirmedReservations: number;
    cancelledReservations: number;
  };
  dailySales: Array<{ date: string; netSales: string; tax: string; gross: string; paidBills: number; bills: number }>;
  weeklySales: Array<{
    label: string;
    firstDay: string;
    lastDay: string;
    days: number;
    partial: boolean;
    netSales: string;
    paidBills: number;
    avgDailyNetSales: string;
  }>;
  waiterSales: Array<{ waiterId: number; fullName: string; isActive: boolean; netSales: string; paidBills: number; bills: number }>;
  tableSales: Array<{
    tableId: number;
    name: string;
    tableNumber: number;
    capacity: number;
    isActive: boolean;
    netSales: string;
    paidBills: number;
    bills: number;
  }>;
  dailyReservations: Array<{ date: string; confirmed: number; cancelled: number; total: number }>;
  weekdayReservations: Array<{ isoWeekday: number; weekday: string; confirmed: number; occurrences: number; avgPerDay: string }>;
}

export interface WaiterTable {
  assignmentId: number;
  tableId: number;
  tableName: string;
  tableNumber: number;
  capacity: number;
  effectiveFrom: string;
  effectiveTo: string | null;
}

export interface ReportExtras {
  previous: {
    year: string;
    month: number;
    netSales: string;
    paidBills: number;
    confirmedReservations: number;
    cancelledReservations: number;
  };
  topItems: Array<{ name: string; quantity: number; netSales: string }>;
  heatmap: { bands: string[]; cells: Array<{ isoWeekday: number; band: number; confirmed: number; avgPerDay: string }> };
}

export interface DaySlot {
  time: string;
  shift: 'LUNCH' | 'DINNER';
  available: number;
  areas: string[];
  bookable: boolean;
  reason: string | null;
}
export interface DayAvailability {
  date: string;
  partySize: number;
  durationMinutes: number;
  slots: DaySlot[];
}

export type FloorStatus = 'AVAILABLE' | 'RESERVED' | 'OCCUPIED' | 'AVAILABLE_SOON' | 'BILLED';
interface FloorBooking {
  reservationId: number;
  guestName: string;
  partySize: number;
  startsAt: string;
  endsAt: string;
  seatedAt: string | null;
}
export interface FloorTable {
  id: number;
  tableNumber: number;
  name: string;
  capacity: number;
  area: string;
  status: FloorStatus;
  waiter: { id: number; fullName: string } | null;
  current: FloorBooking | null;
  next: FloorBooking | null;
  unpaidBill: { id: number; billNumber: string; totalAmount: string; issuedAt: string } | null;
}
export interface Floor {
  at: string;
  areas: string[];
  counts: Record<FloorStatus, number>;
  tables: FloorTable[];
}

export type LoadLevel = 'QUIET' | 'NORMAL' | 'BUSY' | 'HIGH';
import type { ServiceEstimate, OutlookPlan } from '@rr/shared';
export interface ForecastSlot extends ServiceEstimate {
  date: string;
  weekday: string;
  shift: 'LUNCH' | 'DINNER';
  onBooks: number;
  onBooksCovers: number;
  expectedReservations: number;
  expectedWalkIns: number;
  expectedParties: number;
  expectedCovers: number;
  capacity: number;
  utilizationPercent: number;
  level: LoadLevel;
  expectedNetSales: string;
  waitersNeeded: number;
  historyWeeks: number;
  confidence: 'low' | 'medium' | 'high';
}
export interface Forecast {
  diningMinutes: number;
  durationSamples: number;
  noShowPercent: number | null;
  demo: boolean;
  generatedAt: string;
  method: string[];
  window: { from: string; to: string; days: number };
  thresholdPercent: number;
  trend: { ratio: number; rawRatio: number | null; last28Parties: number; previous28Parties: number };
  cancellationRatePercent: number;
  activeTables: number;
  activeWaiters: number;
  turns: { LUNCH: number; DINNER: number };
  slots: ForecastSlot[];
  days: Array<{
    date: string;
    weekday: string;
    expectedParties: number;
    expectedCovers: number;
    onBooks: number;
    expectedNetSales: string;
    peakUtilizationPercent: number;
    level: LoadLevel;
  }>;
  totals: { expectedParties: number; expectedCovers: number; onBooks: number; expectedNetSales: string; expectedCancellations: number };
  history: Array<{ date: string; parties: number }>;
  topItems: Array<{ name: string; expectedQuantity: number; last28Quantity: number }>;
  recommendations: Array<{ severity: 'critical' | 'warning' | 'info' | 'success'; title: string; detail: string }>;
}
export interface Briefing {
  content: string;
  model: string;
  createdAt: string;
  cached: boolean;
}
export interface ForecastResponse {
  today: { bills: number; sales: string };
  plan: OutlookPlan;
  forecast: Forecast;
  ai: { enabled: boolean; model: string; briefing: Briefing | null };
}

export interface AutomationFlow {
  key: 'GUEST_REMINDER' | 'DAILY_DIGEST' | 'HIGH_LOAD_ALERT' | 'UNPAID_BILL_ALERT';
  name: string;
  description: string;
  schedule: string;
  enabled: boolean;
  config: Record<string, number | string>;
  updatedAt: string;
  totalActions: number;
  lastRun: { status: string; summary: string; finishedAt: string } | null;
}
export interface AutomationRun {
  id: number;
  flowKey: string;
  flowName: string;
  trigger: 'SCHEDULE' | 'MANUAL';
  status: 'SUCCEEDED' | 'FAILED';
  actions: number;
  summary: string;
  error: string | null;
  triggeredBy: string | null;
  startedAt: string;
  finishedAt: string;
}
export interface Automations {
  schedulerEnabled: boolean;
  tickSeconds: number;
  flows: AutomationFlow[];
  runs: AutomationRun[];
}

export interface WebhookEndpoint {
  id: number;
  name: string;
  url: string;
  events: string[];
  isActive: boolean;
  secretPreview: string;
  createdAt: string;
  updatedAt: string;
  stats: { sent: number; failed: number; pending: number };
  lastDeliveryAt: string | null;
}
export interface WebhookDelivery {
  id: number;
  endpointId: number;
  endpointName: string;
  eventId: string;
  eventType: string;
  payload: unknown;
  status: 'PENDING' | 'SENT' | 'FAILED';
  attempts: number;
  lifetimeAttempts: number;
  manualRetryCount: number;
  nextAttemptAt: string | null;
  lastAttemptAt: string | null;
  lastStatusCode: number | null;
  lastError: string | null;
  deliveredAt: string | null;
  createdAt: string;
  history: Array<{ attemptNo: number; succeeded: boolean; statusCode: number | null; error: string | null; finishedAt: string }>;
}
