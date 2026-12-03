import { describe, expect, it } from 'vitest';
import { assignBoosts, slugCandidates, sluggify } from './sf2e-character-builder.js';

describe('sluggify', () => {
  it('matches PF2e slugs for names with apostrophes and punctuation', () => {
    expect(sluggify("Meyel's Chosen Pahtra")).toBe('meyels-chosen-pahtra');
    expect(sluggify('Battery (Commercial)')).toBe('battery-commercial');
  });
});

describe('slugCandidates', () => {
  it('tries the builder slug, then without its decorations, then the name', () => {
    expect(slugCandidates('cantrip-expansion-mystic', 'Cantrip Expansion', 'mystic')).toEqual([
      'cantrip-expansion-mystic',
      'cantrip-expansion',
    ]);
    expect(slugCandidates('quilted-armor-sf', undefined, 'mystic')).toEqual([
      'quilted-armor-sf',
      'quilted-armor',
    ]);
    expect(slugCandidates('shield-rm', 'Shield', null)).toEqual(['shield-rm', 'shield']);
  });
});

describe('assignBoosts', () => {
  it('fills restricted slots first and leaves fixed slots to the system', () => {
    const background = {
      '0': { value: ['con', 'wis'] },
      '1': { value: ['str', 'dex', 'con', 'int', 'wis', 'cha'] },
    };
    // "int" would fit the free slot only; "wis" must go to the restricted one.
    expect(assignBoosts(background, ['int', 'wis'])).toEqual({ '0': 'wis', '1': 'int' });

    const ancestry = {
      '0': { value: ['cha'] },
      '1': { value: ['dex'] },
      '2': { value: ['str', 'dex', 'con', 'int', 'wis', 'cha'] },
    };
    expect(assignBoosts(ancestry, ['wis'])).toEqual({ '2': 'wis' });
  });

  it('leaves a slot open when no chosen attribute fits', () => {
    expect(assignBoosts({ '0': { value: ['con', 'wis'] } }, ['str'])).toEqual({});
  });
});
