import { describe, expect, it } from 'vitest';
import { createEmployeeSchema } from './create-employee.dto.js';
import { updateEmployeeProfileSchema } from './update-employee-profile.dto.js';
import { updateEmployeeSchema } from './update-employee.dto.js';

const DEPT_ID = '11111111-1111-4111-8111-111111111111';
const DESIG_ID = '22222222-2222-4222-8222-222222222222';

describe('Employee DTO Input Validation', () => {
  describe('createEmployeeSchema', () => {
    const validBase = {
      firstName: 'Test',
      lastName: 'Employee',
      workEmail: 'test.emp@bistech.com',
      phone: '01711000099',
      departmentId: DEPT_ID,
      designationId: DESIG_ID,
      employmentType: 'full_time' as const,
      joiningDate: '2026-11-23',
      personalProfile: {
        dateOfBirth: '1998-05-14',
        personalEmail: 'personal@example.com',
        personalPhone: '01811000088',
        addressLine: 'House #12, Road-5/A, Block-B!',
        city: 'Dhaka-1212',
        emergencyContactName: 'Jane Doe (Sister) #1',
        emergencyContactPhone: '01911000077',
        emergencyContactRelation: 'Sister / Guardian',
      },
    };

    it('accepts alphabetic names, numeric phones/dates, and alphanumeric/symbol text in other fields', () => {
      const result = createEmployeeSchema.safeParse(validBase);
      expect(result.success).toBe(true);
    });

    it('rejects numbers or symbols in firstName and lastName', () => {
      expect(
        createEmployeeSchema.safeParse({ ...validBase, firstName: 'Test01' }).success,
      ).toBe(false);
      expect(
        createEmployeeSchema.safeParse({ ...validBase, lastName: 'Emp@' }).success,
      ).toBe(false);
    });

    it('rejects non-numeric characters in work phone, personal phone, and emergency contact phone', () => {
      expect(
        createEmployeeSchema.safeParse({ ...validBase, phone: '+8801711000099' }).success,
      ).toBe(false);
      expect(
        createEmployeeSchema.safeParse({
          ...validBase,
          personalProfile: { ...validBase.personalProfile, personalPhone: '018-abc' },
        }).success,
      ).toBe(false);
      expect(
        createEmployeeSchema.safeParse({
          ...validBase,
          personalProfile: {
            ...validBase.personalProfile,
            emergencyContactPhone: '019 1100',
          },
        }).success,
      ).toBe(false);
    });

    it('rejects invalid joiningDate and dateOfBirth formats', () => {
      expect(
        createEmployeeSchema.safeParse({ ...validBase, joiningDate: '23-Nov-2026' }).success,
      ).toBe(false);
      expect(
        createEmployeeSchema.safeParse({
          ...validBase,
          personalProfile: { ...validBase.personalProfile, dateOfBirth: '1998/05/14' },
        }).success,
      ).toBe(false);
    });
  });

  describe('updateEmployeeSchema', () => {
    it('accepts valid alphabetic names, numeric phone, and YYYY-MM-DD joiningDate', () => {
      const result = updateEmployeeSchema.safeParse({
        firstName: 'Ashik',
        lastName: 'Rahman',
        phone: '01711000099',
        joiningDate: '2026-11-23',
        designationTitle: 'Senior Engineer (L2)',
      });
      expect(result.success).toBe(true);
    });

    it('rejects non-alphabetic firstName/lastName and non-numeric phone', () => {
      expect(updateEmployeeSchema.safeParse({ firstName: 'Ashik1' }).success).toBe(false);
      expect(updateEmployeeSchema.safeParse({ lastName: 'Rahman!' }).success).toBe(false);
      expect(updateEmployeeSchema.safeParse({ phone: '+8801711' }).success).toBe(false);
    });
  });

  describe('updateEmployeeProfileSchema', () => {
    it('accepts numeric phones, YYYY-MM-DD dateOfBirth, and symbols/numbers in address/emergency name', () => {
      const result = updateEmployeeProfileSchema.safeParse({
        dateOfBirth: '1998-05-14',
        personalPhone: '01811000088',
        emergencyContactPhone: '01911000077',
        addressLine: 'Apt #4B, Road 12/A!',
        emergencyContactName: 'Guardian #1 (Mom)',
      });
      expect(result.success).toBe(true);
    });

    it('rejects non-numeric personalPhone and emergencyContactPhone', () => {
      expect(
        updateEmployeeProfileSchema.safeParse({ personalPhone: '+8801811000088' }).success,
      ).toBe(false);
      expect(
        updateEmployeeProfileSchema.safeParse({ emergencyContactPhone: 'abc-123' }).success,
      ).toBe(false);
    });
  });
});
