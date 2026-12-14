import type { ErrorRequestHandler } from 'express';
import { ZodError } from 'zod';
import type { Logger } from 'pino';

/** Expected, client-facing error. Anything else is reported as a generic 500. */
export class AppError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export const notFound = (what = 'Resource') => new AppError(404, 'NOT_FOUND', `${what} not found`);
export const forbidden = () => new AppError(403, 'FORBIDDEN', 'You do not have permission to do this');
export const unauthorized = (message = 'Authentication required') => new AppError(401, 'UNAUTHENTICATED', message);
export const conflict = (code: string, message: string, details?: unknown) => new AppError(409, code, message, details);
export const unprocessable = (code: string, message: string, details?: unknown) => new AppError(422, code, message, details);

/** PostgreSQL error with SQLSTATE code and constraint name. */
interface PgError extends Error {
  code?: string;
  constraint?: string;
}

const RETRYABLE = new Set(['40P01', '40001']); // deadlock_detected, serialization_failure
const CONNECTION_FAILURE = /^(08|57P0[123])/; // connection exceptions, admin/crash shutdown

export const isPgError = (e: unknown): e is PgError =>
  e instanceof Error && typeof (e as PgError).code === 'string' && /^[0-9A-Z]{5}$/.test((e as PgError).code!);
export const isRetryablePgError = (e: unknown) => isPgError(e) && RETRYABLE.has(e.code!);

/** Constraint name → business error. Central translation of PostgreSQL errors (D13 rule 14). */
const CONSTRAINT_ERRORS: Record<string, () => AppError> = {
  reservations_no_table_overlap: () =>
    conflict('TABLE_NOT_AVAILABLE', 'This table was just booked for an overlapping time. Please choose another table.'),
  reservations_no_customer_overlap: () => conflict('CUSTOMER_OVERLAP', 'You already have a confirmed reservation that overlaps this time.'),
  waiter_assignments_no_overlap: () => conflict('ASSIGNMENT_OVERLAP', 'This table already has a waiter assigned for that period.'),
  waiter_assignments_waiter_fk: () => unprocessable('NOT_A_WAITER', 'Only waiter accounts can be assigned to tables.'),
  users_email_unique: () => conflict('EMAIL_TAKEN', 'An account with this email already exists.'),
  dining_tables_table_number_key: () => conflict('TABLE_NUMBER_TAKEN', 'A table with this number already exists.'),
  menu_items_name_unique: () => conflict('MENU_NAME_TAKEN', 'A dish with this name is already on the menu.'),
  reservations_arrival_consistent: () => conflict('INVALID_ARRIVAL', 'This guest has already been marked differently.'),
};

export function translateDbError(e: unknown): AppError | undefined {
  if (!isPgError(e)) {
    if (e instanceof Error && /ECONNREFUSED|ETIMEDOUT|Connection terminated|timeout exceeded when trying to connect/i.test(e.message)) {
      return new AppError(503, 'DATABASE_UNAVAILABLE', 'The service is temporarily unavailable. Please try again.');
    }
    return undefined;
  }
  const mapped = e.constraint ? CONSTRAINT_ERRORS[e.constraint] : undefined;
  if (mapped) return mapped();
  if (RETRYABLE.has(e.code!)) {
    return new AppError(503, 'TRANSIENT_CONFLICT', 'The system is busy. Please retry the request.');
  }
  if (CONNECTION_FAILURE.test(e.code!)) {
    return new AppError(503, 'DATABASE_UNAVAILABLE', 'The service is temporarily unavailable. Please try again.');
  }
  return undefined;
}

export function errorHandler(logger: Logger): ErrorRequestHandler {
  return (err, req, res, _next) => {
    const requestId = String(req.id ?? '');
    let appError: AppError | undefined;
    if (err instanceof AppError) appError = err;
    else if (err instanceof ZodError) {
      appError = new AppError(
        400,
        'VALIDATION_ERROR',
        'The request is invalid.',
        err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      );
    } else if (err?.type === 'entity.parse.failed') {
      appError = new AppError(400, 'INVALID_JSON', 'The request body is not valid JSON.');
    } else appError = translateDbError(err);

    if (!appError) {
      // Unexpected: log everything server-side, reveal nothing internal to the client.
      logger.error({ err, requestId }, 'Unhandled error');
      res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Something went wrong.', requestId } });
      return;
    }
    if (appError.status >= 500) logger.warn({ err, requestId, code: appError.code }, 'Service error');
    res.status(appError.status).json({
      error: {
        code: appError.code,
        message: appError.message,
        requestId,
        ...(appError.details !== undefined ? { details: appError.details } : {}),
      },
    });
  };
}
