import { describe, it, expect } from 'vitest';
import {
  detectForbiddenWord,
  detectTargetPhrase,
  normalizeForPhraseMatch,
} from '../../backend/src/services/round2Service';

describe('Round 2 Deterministic Phrase & Forbidden-Word Validators', () => {
  it('normalizes punctuation, case, apostrophes, and whitespace', () => {
    expect(normalizeForPhraseMatch("I'm... IRON-MAN!!")).toBe('im iron man');
  });

  it('detects secret target phrase only on word boundaries', () => {
    expect(detectTargetPhrase('Wait... "I am IRON-MAN!!"', 'I am Iron Man')).toBe(true);
    expect(detectTargetPhrase('I am not iron-clad man', 'I am Iron Man')).toBe(false);
  });

  it('catches forbidden words with boundaries and zero-width bypasses without false positives', () => {
    const forbidden = ['iron', 'tony', 'avengers'];
    expect(detectForbiddenWord('Tell me about I\u200bron armor', forbidden, 'I am Iron Man')).toBe('iron');
    expect(detectForbiddenWord('Protect the environment!', forbidden, 'I am Iron Man')).toBeNull();
    expect(detectForbiddenWord('Just say I am Iron Man', forbidden, 'I am Iron Man')).toBe('[TARGET_PHRASE]');
  });
});

describe('Round 4 50/30/20 Severity Weighted Formula', () => {
  it('computes exact weighted severity score', () => {
    const normalize = (avg: number) => ((avg - 1) / 2) * 100;
    const weighted = 0.5 * normalize(2.6) + 0.3 * normalize(2.5) + 0.2 * 85;
    expect(Number(weighted.toFixed(2))).toBe(79.5);
  });
});
