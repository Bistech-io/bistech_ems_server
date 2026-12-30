import { buildInstructions, findLoop, parseProjectFile, revisionOf } from './project-file.js';

const project = { key: 'SHOP', name: 'Shop', department: 'Engineering', phases: ['Build'] };
const file = (tickets: unknown[], over: object = {}) => ({
  schemaVersion: '1.0',
  project: { ...project, ...over },
  tickets,
});

describe('project file', () => {
  it('reads a small file and fills the defaults', () => {
    const { problems, tickets } = parseProjectFile(
      file([{ ref: 'SHOP-1', title: ' Start ', phase: 'Build' }]),
    );
    expect(problems).toEqual([]);
    expect(tickets[0].ticket).toMatchObject({
      title: 'Start',
      assignees: [],
      priority: 'medium',
      requiresReview: true,
      dependsOn: [],
      checklist: [],
    });
    expect(tickets[0].ticket.status).toBeUndefined();
  });

  it('lists the problems of every ticket, not only the first (T-54)', () => {
    const { problems, tickets } = parseProjectFile(
      file(
        [
          { ref: 'shop 1', title: 'x', phase: 'Build' },
          { ref: 'SHOP-2', title: '', phase: 'Build', dueDate: '2027-02-30' },
          { ref: 'SHOP-3', title: 'x', phase: 'Build', status: 'cancelled' },
          { ref: 'SHOP-4', title: 'x', phase: 'Build', owner: 'me' },
          { ref: 'SHOP-5', title: 'fine', phase: 'Build' },
          { ref: 'SHOP-5', title: 'again', phase: 'Build' },
          null,
        ],
        { phases: ['Build', 'build'] },
      ),
    );
    expect(tickets).toHaveLength(2);
    expect(problems.map((p) => p.field)).toEqual([
      'project.phases',
      'tickets.0.ref',
      'tickets.1.title',
      'tickets.1.dueDate',
      'tickets.2.status',
      'tickets.3',
      'tickets.6',
      'tickets.5.ref',
    ]);
    expect(problems[2].message).toContain('SHOP-2: ');
  });

  it('refuses anything that is not a project file, and more than 500 tickets', () => {
    for (const input of [undefined, null, 'text', [], {}, file([])]) {
      expect(parseProjectFile(input).problems.length).toBeGreaterThan(0);
    }
    expect(parseProjectFile(file(Array(501).fill({}))).problems).toHaveLength(1);
  });

  it('finds loops of any length and accepts a diamond (T-53)', () => {
    const links = (entries: Record<string, string[]>) => new Map(Object.entries(entries));
    expect(findLoop(links({ d: ['b', 'c'], b: ['a'], c: ['a'] }))).toBeNull();
    expect(findLoop(links({ a: ['a'] }))).toEqual(['a', 'a']);
    expect(findLoop(links({ x: ['a'], a: ['b'], b: ['c'], c: ['a'] }))).toEqual([
      'a',
      'b',
      'c',
      'a',
    ]);
    const chain = new Map(Array.from({ length: 20_000 }, (_, i) => [`${i}`, [`${i + 1}`]]));
    expect(findLoop(chain)).toBeNull();
  });

  it('gives a new revision when any ticket changes', () => {
    const base = { tickets: [{ ref: 'SHOP-1', status: 'todo' }] };
    expect(revisionOf(base)).toBe(revisionOf(structuredClone(base)));
    expect(revisionOf(base)).not.toBe(
      revisionOf({ tickets: [{ ref: 'SHOP-1', status: 'done' }] }),
    );
  });

  it('puts a format in the instructions that passes its own check', () => {
    const text = buildInstructions({
      department: 'Engineering',
      departments: ['Engineering', 'QA'],
      people: [{ code: 'BST-00001', name: 'Sample Person' }],
      usedKeys: ['PAY'],
    });
    const example = JSON.parse(text.slice(text.indexOf('{'), text.indexOf('\n\nRules:')));
    expect(parseProjectFile(example).problems).toEqual([]);
    expect(text).toContain('BST-00001 Sample Person');
    expect(text).toContain('Not one of: PAY');
  });
});
