export class AppError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  public readonly details?: Record<string, unknown>;

  constructor(
    statusCode: number,
    code: string,
    message: string,
    details?: Record<string, unknown>
  ) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export function isAppError(err: unknown): err is AppError {
  return err instanceof AppError;
}

/**
 * Maps PostgreSQL SQLSTATE error codes to safe, non-leaking AppErrors.
 */
export function mapDatabaseError(err: unknown): AppError {
  if (isAppError(err)) return err;

  const pgErr = err as { code?: string; constraint?: string };
  const code = pgErr?.code;

  switch (code) {
    case '23505': // unique_violation
      return new AppError(409, 'CONFLICT', 'A resource with this unique identifier already exists.');
    case '23503': // foreign_key_violation
      return new AppError(400, 'INVALID_REFERENCE', 'Referenced resource does not exist or is not accessible.');
    case '23514': // check_violation
      return new AppError(400, 'CONSTRAINT_VIOLATION', 'Submitted data violated a data integrity rule.');
    case '22P02': // invalid_text_representation (e.g. bad UUID)
      return new AppError(400, 'INVALID_IDENTIFIER', 'One or more identifiers have an invalid format.');
    case '42501': // insufficient_privilege (including RLS denial)
      return new AppError(403, 'FORBIDDEN', 'Access to the requested resource was denied.');
    case '40001': // serialization_failure
    case '40P01': // deadlock_detected
      return new AppError(409, 'CONCURRENCY_CONFLICT', 'A concurrent modification occurred. Please retry.');
    case '53300': // too_many_connections
      return new AppError(503, 'DATABASE_BUSY', 'The database is temporarily busy. Please retry.');
    default:
      return new AppError(500, 'DATABASE_ERROR', 'A database error occurred while processing the request.');
  }
}
