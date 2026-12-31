import { createHash } from 'node:crypto';
import { z } from 'zod';
import { phaseNameSchema } from './dto/project.dto.js';

/** One project as JSON, written and read by people and their agents (FSD 2.12). */

export const MAX_TICKETS = 500;
const KEY_RE = /^[A-Z][A-Z0-9]{1,9}$/;
const REF_RE = /^[A-Z][A-Z0-9]{1,9}-[A-Z0-9][A-Z0-9-]*$/;

const isRealDate = (value: string) => {
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
};
const unique = (values: readonly string[]) => new Set(values).size === values.length;

const projectSchema = z
  .object({
    key: z.string().regex(KEY_RE, 'key must be 2 to 10 capital letters or digits, letter first'),
    name: z.string().trim().min(1, 'name is required').max(120, 'name max 120 chars'),
    description: z.string().trim().max(4000, 'description max 4000 chars').optional(),
    department: z.string().trim().min(1, 'department is required'),
    phases: z
      .array(phaseNameSchema)
      .min(1, 'At least one phase is required')
      .max(12, 'At most 12 phases are allowed')
      .refine((p) => unique(p.map((name) => name.toLowerCase())), 'Phase names must be different'),
    revision: z.string().max(64).optional(),
  })
  .strict();

const ticketSchema = z
  .object({
    ref: z.string().max(40, 'ref max 40 chars').regex(REF_RE, 'ref must look like KEY-1'),
    title: z.string().trim().min(1, 'title is required').max(150, 'title max 150 chars'),
    phase: z.string().trim().min(1, 'phase is required'),
    description: z.string().trim().max(4000, 'description max 4000 chars').optional(),
    department: z.string().trim().min(1).optional(),
    status: z.enum(['todo', 'in_progress', 'in_review', 'changes_requested', 'done']).optional(),
    assignees: z
      .array(z.string().trim())
      .max(50, 'At most 50 assignees')
      .refine(unique, 'The same person is listed twice')
      .default([]),
    priority: z.enum(['low', 'medium', 'high', 'urgent']).default('medium'),
    dueDate: z.string().refine(isRealDate, 'dueDate must be a real date, YYYY-MM-DD').optional(),
    requiresReview: z.boolean().default(true),
    dependsOn: z
      .array(z.string())
      .max(50, 'At most 50 links')
      .refine(unique, 'The same ticket is listed twice')
      .default([]),
    checklist: z
      .array(
        z
          .object({
            title: z.string().trim().min(1, 'title is required').max(200, 'title max 200 chars'),
            description: z.string().trim().max(2000, 'description max 2000 chars').optional(),
            done: z.boolean().optional(),
          })
          .strict(),
      )
      .max(50, 'At most 50 checklist items')
      .default([]),
  })
  .strict();

const envelopeSchema = z
  .object({
    schemaVersion: z.literal('1.0', 'schemaVersion must be "1.0"'),
    project: z.unknown(),
    tickets: z
      .array(z.unknown())
      .min(1, 'At least one ticket is required')
      .max(MAX_TICKETS, `At most ${MAX_TICKETS} tickets are allowed`),
  })
  .strict();

export type FileProject = z.infer<typeof projectSchema>;
export type FileTicket = z.infer<typeof ticketSchema>;
export interface FileProblem {
  field: string;
  message: string;
}
export interface ParsedProjectFile {
  project: FileProject | null;
  /** Tickets with a valid shape, with their place in the file. */
  tickets: Array<{ index: number; ticket: FileTicket }>;
  problems: FileProblem[];
}

const problemsOf = (error: z.ZodError, prefix: string, label = ''): FileProblem[] =>
  error.issues.map((issue) => ({
    field: [prefix, ...issue.path].filter((part) => part !== '').join('.') || 'file',
    message: label + issue.message,
  }));

/** Reads every ticket on its own, so one broken ticket does not hide problems in the others. */
export function parseProjectFile(input: unknown): ParsedProjectFile {
  const envelope = envelopeSchema.safeParse(input);
  if (!envelope.success) {
    return { project: null, tickets: [], problems: problemsOf(envelope.error, '') };
  }
  const problems: FileProblem[] = [];
  const project = projectSchema.safeParse(envelope.data.project);
  if (!project.success) problems.push(...problemsOf(project.error, 'project'));

  const tickets: ParsedProjectFile['tickets'] = [];
  envelope.data.tickets.forEach((raw, index) => {
    const ticket = ticketSchema.safeParse(raw);
    if (ticket.success) {
      tickets.push({ index, ticket: ticket.data });
      return;
    }
    const ref = (raw as { ref?: unknown } | null)?.ref;
    const label = typeof ref === 'string' ? `${ref.slice(0, 40)}: ` : '';
    problems.push(...problemsOf(ticket.error, `tickets.${index}`, label));
  });

  const seen = new Set<string>();
  for (const { index, ticket } of tickets) {
    if (seen.has(ticket.ref)) {
      problems.push({ field: `tickets.${index}.ref`, message: `${ticket.ref} is used twice` });
    }
    seen.add(ticket.ref);
  }
  return { project: project.success ? project.data : null, tickets, problems };
}

/** Changes when anything in the exported tickets changes. */
export function revisionOf(content: unknown): string {
  return createHash('sha256').update(JSON.stringify(content)).digest('hex').slice(0, 16);
}

/** One loop in the links as a list of tickets, or null. */
export function findLoop(waitsFor: ReadonlyMap<string, readonly string[]>): string[] | null {
  const finished = new Set<string>();
  for (const start of waitsFor.keys()) {
    if (finished.has(start)) continue;
    const path: string[] = [start];
    const onPath = new Set(path);
    const next = [0];
    while (path.length > 0) {
      const current = path[path.length - 1];
      const blockers = waitsFor.get(current) ?? [];
      const position = next[next.length - 1]++;
      if (position >= blockers.length) {
        finished.add(current);
        onPath.delete(current);
        path.pop();
        next.pop();
        continue;
      }
      const blocker = blockers[position];
      if (onPath.has(blocker)) return [...path.slice(path.indexOf(blocker)), blocker];
      if (finished.has(blocker)) continue;
      path.push(blocker);
      onPath.add(blocker);
      next.push(0);
    }
  }
  return null;
}

/** What an agent needs to write a file for a new project. */
export function buildInstructions(context: {
  department: string;
  departments: string[];
  people: Array<{ code: string; name: string }>;
  usedKeys: string[];
}): string {
  const example = {
    schemaVersion: '1.0',
    project: {
      key: 'SHORTKEY',
      name: 'Project name',
      department: context.department,
      phases: ['Plan', 'Build', 'Test'],
    },
    tickets: [
      {
        ref: 'SHORTKEY-1',
        title: 'First ticket',
        phase: 'Plan',
        description: 'What to do',
        assignees: [],
        priority: 'medium',
        dueDate: '2027-01-31',
        dependsOn: [],
        checklist: [{ title: 'First step' }],
      },
    ],
  };
  return `Break the project described at the end into tickets, in this format:

${JSON.stringify(example, null, 2)}

Rules:
- Return only the JSON. Add no other fields.
- project.key: 2 to 10 capital letters or digits, starting with a letter. Not one of: ${context.usedKeys.join(', ') || '(none yet)'}.
- project.department: keep "${context.department}".
- project.phases: 1 to 12 stages, in order.
- ref: the project key, a dash and a number. Every ref is different.
- phase: exactly one of project.phases.
- department: only when another department does that ticket. One of: ${context.departments.join(', ')}.
- assignees: employee codes, or [] if unknown. Never invent a code. People: ${context.people.map((p) => `${p.code} ${p.name}`).join(', ')}.
- status: todo, in_progress, in_review, changes_requested or done. Leave it out for new tickets.
- priority: low, medium, high or urgent. dueDate: YYYY-MM-DD, or leave it out.
- dependsOn: refs that must be finished first. Never create a loop.
- checklist: the small steps inside the ticket.
- title: up to 150 characters. At most ${MAX_TICKETS} tickets.

Project to plan:
(write what the project is here)`;
}
