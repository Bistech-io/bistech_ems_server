import { z } from 'zod';

export const REMOTE_DESK_STATUSES = [
  'active',
  'brb',
  'in_call',
  'prayer',
  'lunch',
  'meeting',
  'dnd',
] as const;

export const GENDER_SETS = ['male', 'female'] as const;

export const MALE_HAIR_STYLES = ['small', 'medium', 'big'] as const;
export const FEMALE_HAIR_STYLES = ['female_long', 'female_bun'] as const;
export const ALL_HAIR_STYLES = [...MALE_HAIR_STYLES, ...FEMALE_HAIR_STYLES] as const;

export const HAIR_COLORS = ['black', 'dark_brown', 'brown', 'grey'] as const;

export const MALE_HEAD_COVERINGS = ['none', 'tupi', 'cap'] as const;
export const FEMALE_HEAD_COVERINGS = ['none', 'hijab', 'orna'] as const;
export const ALL_HEAD_COVERINGS = ['none', 'tupi', 'cap', 'hijab', 'orna'] as const;

export const MALE_DRESS_STYLES = ['shirt', 'tshirt', 'panjabi'] as const;
export const FEMALE_DRESS_STYLES = ['kameez', 'kurti', 'abaya'] as const;
export const ALL_DRESS_STYLES = [...MALE_DRESS_STYLES, ...FEMALE_DRESS_STYLES] as const;

export const DRESS_COLORS = [
  'white',
  'sky',
  'navy',
  'maroon',
  'green',
  'mustard',
  'grey',
  'black',
] as const;

export const DESK_ITEMS = [
  'plant',
  'rubiks_cube',
  'toy_car',
  'coffee_mug',
  'table_lamp',
  'pen_pot',
  'clock',
  'calendar',
  'notebook_stack',
  'water_bottle',
] as const;

export const MAX_DESK_ITEMS = 4;

export const NOTE_EXPIRY_OPTIONS = ['1h', '4h', 'shift_end', 'never'] as const;

export const updateRemoteStatusSchema = z
  .object({
    status: z.enum(REMOTE_DESK_STATUSES),
    brbMinutes: z.number().int().min(1).max(60).optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.status === 'brb' && val.brbMinutes === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['brbMinutes'],
        message: 'brbMinutes (1-60) is required when status is brb',
      });
    }
    if (val.status !== 'brb' && val.brbMinutes !== undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['brbMinutes'],
        message: 'brbMinutes is only allowed when status is brb',
      });
    }
  });

export type UpdateRemoteStatusDto = z.infer<typeof updateRemoteStatusSchema>;

export const putRemoteTalkSchema = z
  .object({
    text: z
      .string()
      .transform((value) => value.replace(/[\r\n]+/g, ' ').trim())
      .pipe(
        z
          .string()
          .min(1, 'Talk text is required')
          .max(80, 'Talk text must be at most 80 characters'),
      ),
    minutes: z.number().int().min(1).max(15),
  })
  .strict();

export type PutRemoteTalkDto = z.infer<typeof putRemoteTalkSchema>;

export const putRemoteNoteSchema = z
  .object({
    text: z
      .string()
      .transform((value) => value.replace(/[\r\n]+/g, ' ').trim())
      .pipe(
        z
          .string()
          .min(1, 'Note text is required')
          .max(100, 'Note text must be at most 100 characters'),
      ),
    expiresIn: z.enum(NOTE_EXPIRY_OPTIONS),
  })
  .strict();

export type PutRemoteNoteDto = z.infer<typeof putRemoteNoteSchema>;

export const putRemoteAvatarSchema = z
  .object({
    genderSet: z.enum(GENDER_SETS),
    hairStyle: z.enum(ALL_HAIR_STYLES),
    hairColor: z.enum(HAIR_COLORS),
    headCovering: z.enum(ALL_HEAD_COVERINGS),
    dressStyle: z.enum(ALL_DRESS_STYLES),
    dressColor: z.enum(DRESS_COLORS),
    deskItems: z
      .array(z.enum(DESK_ITEMS))
      .max(MAX_DESK_ITEMS, `Select at most ${MAX_DESK_ITEMS} desk items`)
      .transform((items) => Array.from(new Set(items))),
  })
  .strict()
  .superRefine((val, ctx) => {
    const allowedHair: readonly string[] =
      val.genderSet === 'male' ? MALE_HAIR_STYLES : FEMALE_HAIR_STYLES;
    if (!allowedHair.includes(val.hairStyle)) {
      ctx.addIssue({
        code: 'custom',
        path: ['hairStyle'],
        message: `hairStyle "${val.hairStyle}" is not valid for genderSet "${val.genderSet}"`,
      });
    }

    const allowedCovering: readonly string[] =
      val.genderSet === 'male' ? MALE_HEAD_COVERINGS : FEMALE_HEAD_COVERINGS;
    if (!allowedCovering.includes(val.headCovering)) {
      ctx.addIssue({
        code: 'custom',
        path: ['headCovering'],
        message: `headCovering "${val.headCovering}" is not valid for genderSet "${val.genderSet}"`,
      });
    }

    const allowedDress: readonly string[] =
      val.genderSet === 'male' ? MALE_DRESS_STYLES : FEMALE_DRESS_STYLES;
    if (!allowedDress.includes(val.dressStyle)) {
      ctx.addIssue({
        code: 'custom',
        path: ['dressStyle'],
        message: `dressStyle "${val.dressStyle}" is not valid for genderSet "${val.genderSet}"`,
      });
    }
  });

export type PutRemoteAvatarDto = z.infer<typeof putRemoteAvatarSchema>;
