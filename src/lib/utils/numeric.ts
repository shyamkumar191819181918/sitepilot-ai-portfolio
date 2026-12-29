import { AppError } from './errors';

/**
 * Explicitly parses PostgreSQL NUMERIC / string / number values into finite JS numbers.
 * Never overrides global `pg` type parsers.
 */
export function parseFiniteNumber(
  value: unknown,
  fieldName = 'number'
): number | null {
  if (value === null || value === undefined || value === '') {
    return null;
  }

  let parsed: number;
  if (typeof value === 'number') {
    parsed = value;
  } else if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!/^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(trimmed)) {
      throw new AppError(500, 'INVALID_NUMERIC_VALUE', `Invalid numeric value for ${fieldName}.`);
    }
    parsed = Number(trimmed);
  } else {
    throw new AppError(500, 'INVALID_NUMERIC_VALUE', `Unexpected numeric type for ${fieldName}.`);
  }

  if (!Number.isFinite(parsed)) {
    throw new AppError(500, 'NON_FINITE_NUMERIC_VALUE', `Non-finite numeric value for ${fieldName}.`);
  }

  return parsed;
}

export function assertSafePositiveInteger(value: number, fieldName: string): number {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new AppError(400, 'INVALID_INTEGER', `${fieldName} must be a positive safe integer.`);
  }
  return value;
}

export function getUtcDateString(date: Date = new Date()): string {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function isValidUtcDateString(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && getUtcDateString(parsed) === value;
}
