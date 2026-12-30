import { z } from 'zod';

export const phaseNameSchema = z
  .string()
  .trim()
  .min(1, 'Phase name is required')
  .max(60, 'Phase name max 60 chars');

export const updateProjectSchema = z
  .object({
    name: z.string().trim().min(1, 'name is required').max(120, 'name max 120 chars').optional(),
    /** The full ordered list. A phase without an id is new; a phase left out is removed. */
    phases: z
      .array(
        z
          .object({
            id: z.string().uuid('Phase id must be a valid UUID').optional(),
            name: phaseNameSchema,
          })
          .strict(),
      )
      .min(1, 'A project needs at least one phase')
      .max(12, 'At most 12 phases are allowed')
      .optional(),
  })
  .strict()
  .refine((d) => d.name !== undefined || d.phases !== undefined, {
    message: 'Nothing to update',
  })
  .refine(
    (d) => !d.phases || new Set(d.phases.map((p) => p.name.toLowerCase())).size === d.phases.length,
    { message: 'Phase names must be different', path: ['phases'] },
  );
export type UpdateProjectDto = z.infer<typeof updateProjectSchema>;
