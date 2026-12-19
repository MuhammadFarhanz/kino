import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { cn } from '../src/lib/utils.js';

describe('cn', () => {
  it('joins conditional class names', () => {
    assert.equal(cn('px-2', false && 'hidden', 'text-sm'), 'px-2 text-sm');
  });

  it('merges conflicting Tailwind utility classes', () => {
    assert.equal(cn('px-2 py-1', 'px-4'), 'py-1 px-4');
  });
});
