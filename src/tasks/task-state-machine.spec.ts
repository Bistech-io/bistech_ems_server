import { ConflictException } from '@nestjs/common';
import {
  assertCanSubmitFromStatus,
} from './task-state-machine.js';

describe('task-state-machine', () => {
  it('allows submission from todo, in_progress, changes_requested and rejects done/in_review', () => {
    expect(() => assertCanSubmitFromStatus('todo')).not.toThrow();
    expect(() => assertCanSubmitFromStatus('in_progress')).not.toThrow();
    expect(() => assertCanSubmitFromStatus('changes_requested')).not.toThrow();
    expect(() => assertCanSubmitFromStatus('done')).toThrow(ConflictException);
    expect(() => assertCanSubmitFromStatus('in_review')).toThrow(ConflictException);
  });
});
