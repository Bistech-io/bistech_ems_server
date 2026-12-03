import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import {
  DTO_SAMPLE_MATRIX,
  type InvalidSampleCase,
  type ValidSampleCase,
} from './dto-samples.js';

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function buildInput(
  baseValid: unknown,
  sample: Pick<ValidSampleCase | InvalidSampleCase, 'patch' | 'payload'>,
): unknown {
  if ('payload' in sample && sample.payload !== undefined) {
    return sample.payload;
  }
  if (!isPlainObject(baseValid) || !sample.patch) {
    return baseValid;
  }

  const merged: Record<string, unknown> = { ...baseValid };
  for (const [key, value] of Object.entries(sample.patch)) {
    if (value === undefined) {
      delete merged[key];
    } else if (isPlainObject(value) && isPlainObject(merged[key])) {
      merged[key] = { ...merged[key], ...value };
    } else {
      merged[key] = value;
    }
  }
  return merged;
}

function formatZodIssues(issues: z.core.$ZodIssue[]): string {
  return issues
    .map((issue) => {
      const path = issue.path.length > 0 ? issue.path.join('.') : '(root)';
      return `${path}: ${issue.message}`;
    })
    .join('; ');
}

describe('Data-Driven DTO Sample-Input Validation Matrix', () => {
  describe.each(DTO_SAMPLE_MATRIX)('$name', (suite) => {
    it('accepts baseValid sample payload', () => {
      const result = suite.schema.safeParse(suite.baseValid);
      if (!result.success) {
        throw new Error(
          `Expected baseValid for "${suite.name}" to pass, but failed: ${formatZodIssues(result.error.issues)}`,
        );
      }
      expect(result.success).toBe(true);
    });

    if (suite.shouldPass && suite.shouldPass.length > 0) {
      it.each(suite.shouldPass)('PASS sample: $label', (sample) => {
        const candidate = buildInput(suite.baseValid, sample);
        const result = suite.schema.safeParse(candidate);
        if (!result.success) {
          throw new Error(
            `Expected valid sample "${sample.label}" for "${suite.name}" to pass, but failed: ${formatZodIssues(result.error.issues)}`,
          );
        }
        expect(result.success).toBe(true);
        if (sample.expectedParsed) {
          expect(result.data).toMatchObject(sample.expectedParsed);
        }
      });
    }

    if (suite.shouldFail && suite.shouldFail.length > 0) {
      it.each(suite.shouldFail)('FAIL sample: $label', (sample) => {
        const candidate = buildInput(suite.baseValid, sample);
        const result = suite.schema.safeParse(candidate);
        if (result.success) {
          throw new Error(
            `Expected invalid sample "${sample.label}" for "${suite.name}" to fail validation, but it passed.`,
          );
        }

        const issues = result.error.issues;
        expect(issues.length).toBeGreaterThan(0);

        if (sample.expectedField) {
          const matchedField = issues.some(
            (issue) => issue.path.join('.') === sample.expectedField,
          );
          if (!matchedField) {
            throw new Error(
              `Expected failure on field "${sample.expectedField}" for "${sample.label}", got: ${formatZodIssues(issues)}`,
            );
          }
          expect(matchedField).toBe(true);
        }

        if (sample.expectedMessageIncludes) {
          const expectedText = sample.expectedMessageIncludes.toLowerCase();
          const matchedMessage = issues.some((issue) =>
            issue.message.toLowerCase().includes(expectedText),
          );
          if (!matchedMessage) {
            throw new Error(
              `Expected error message containing "${sample.expectedMessageIncludes}" for "${sample.label}", got: ${formatZodIssues(issues)}`,
            );
          }
          expect(matchedMessage).toBe(true);
        }
      });
    }
  });
});
