import mongoose from 'mongoose';
import { z } from 'zod';
import { BadRequestError } from './errors';

export const DEFAULT_LIMIT = 10;
export const MAX_LIMIT = 50;

export const isObjectId = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^[a-f\d]{24}$/i.test(value) &&
  mongoose.isValidObjectId(value);

/** Throws 400 unless value is a 24-hex ObjectId string */
export const assertObjectId = (value: unknown, name = 'id'): string => {
  if (!isObjectId(value)) {
    throw new BadRequestError(`Invalid ${name}`);
  }
  return value;
};

/**
 * Returns the value if it is a string, undefined if absent, and throws 400 for anything
 * else (arrays, objects) to block operator injection.
 */
export const optionalString = (value: unknown, name: string): string | undefined => {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string') {
    throw new BadRequestError(`${name} must be a string`);
  }
  return value;
};

export const requiredString = (value: unknown, name: string): string => {
  const result = optionalString(value, name);
  if (!result) {
    throw new BadRequestError(`${name} is required`);
  }
  return result;
};

const parseIntStrict = (value: unknown, name: string): number | undefined => {
  if (value === undefined || value === '') return undefined;
  if (typeof value !== 'string' || !/^-?\d+$/.test(value)) {
    throw new BadRequestError(`${name} must be an integer`);
  }
  return parseInt(value, 10);
};

export const getPagination = (query: Record<string, unknown>) => {
  const limit = parseIntStrict(query.limit, 'limit') ?? DEFAULT_LIMIT;
  const skip = parseIntStrict(query.skip, 'skip') ?? 0;

  if (limit < 1 || limit > MAX_LIMIT) {
    throw new BadRequestError(`limit must be between 1 and ${MAX_LIMIT}`);
  }
  if (skip < 0) {
    throw new BadRequestError('skip must be >= 0');
  }

  return { limit, skip };
};

export const zodErrorMessage = (error: z.ZodError) =>
  error.issues.map((e: { message: string }) => e.message).join(', ');

/** Parses data with a zod schema, throwing a 400 with joined messages on failure */
export const parseOrThrow = <T extends z.ZodTypeAny>(
  schema: T,
  data: unknown
): z.infer<T> => {
  const result = schema.safeParse(data);
  if (!result.success) {
    throw new BadRequestError(zodErrorMessage(result.error));
  }
  return result.data;
};

/** Extracts the hostname from a pageId (e.g. "example.com/post"), 400 if invalid */
export const domainFromPageId = (pageId: string): string => {
  try {
    return new URL('https://' + pageId).hostname;
  } catch {
    throw new BadRequestError('Invalid pageId');
  }
};

/** Validates the fingerprint header */
export const getFingerprint = (
  value: unknown,
  required: boolean,
  action = 'this action'
) => {
  if (value === undefined || value === '') {
    if (required) throw new BadRequestError(`Fingerprint required for ${action}`);
    return undefined;
  }
  if (typeof value !== 'string' || value.length > 200) {
    throw new BadRequestError('Invalid fingerprint');
  }
  return value;
};

export const isDuplicateKeyError = (e: unknown) =>
  typeof e === 'object' && e !== null && (e as { code?: number }).code === 11000;

/** Hostname of an http(s) URL; throws 400 for anything else */
export const httpUrlHostname = (value: string, message = 'Invalid page URL'): string => {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new BadRequestError(message);
  }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || !url.hostname) {
    throw new BadRequestError(message);
  }
  return url.hostname;
};

/** Hostname of DASHBOARD_URL (the website dashboard), or undefined if not configured */
export const getDashboardDomain = (): string | undefined => {
  try {
    return new URL(process.env.DASHBOARD_URL as string).hostname || undefined;
  } catch {
    return undefined;
  }
};
