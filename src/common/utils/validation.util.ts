import { BadRequestException } from '@nestjs/common';
import { z } from 'zod';

/** Parses request input, or throws the standard 400 VALIDATION_ERROR response. */
export function parseInput<T extends z.ZodType>(schema: T, input: unknown): z.infer<T> {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  throw new BadRequestException({
    code: 'VALIDATION_ERROR',
    message: 'Validation failed',
    details: result.error.issues.map((issue) => ({
      field: issue.path.join('.') || 'body',
      message: issue.message,
    })),
  });
}

export function parseId(value: unknown, field = 'id'): string {
  return parseInput(
    z.object({ [field]: z.string().uuid(`${field} must be a valid UUID`) }),
    { [field]: value },
  )[field] as string;
}
