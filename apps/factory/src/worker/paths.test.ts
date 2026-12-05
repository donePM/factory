import { describe, expect, it } from 'vitest';
import { branchName } from './paths.ts';

describe('branchName', () => {
  it('transliterates accents and ß instead of splitting words', () => {
    const id = 'dad0afdc-0000-0000-0000-000000000000';
    expect(branchName({ id, title: 'multiply ergänzen' })).toBe('factory/pkg-dad0afdc-multiply-erganzen');
    expect(branchName({ id, title: 'Zu groß!' })).toBe('factory/pkg-dad0afdc-zu-gross');
    expect(branchName({ id, title: '???' })).toBe('factory/pkg-dad0afdc');
  });
});
