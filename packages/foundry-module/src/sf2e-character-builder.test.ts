import { describe, expect, it } from 'vitest';
import {
  Sf2eCharacterBuilder,
  assignBoosts,
  slugCandidates,
  sluggify,
  spontaneousSlots,
} from './sf2e-character-builder.js';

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

describe('Sf2eCharacterBuilder.applyPicks', () => {
  it("answers a feat's own choices from a config list, in order", () => {
    const source = {
      system: {
        rules: [
          { key: 'ChoiceSet', flag: 'assurance', choices: { config: 'skills' } },
          { key: 'ChoiceSet', flag: 'feature', choices: { filter: ['item:tag:x'] } },
          { key: 'ChoiceSet', flag: 'done', choices: { config: 'skills' }, selection: 'arcana' },
          { key: 'SubstituteRoll' },
        ],
      },
    };
    Sf2eCharacterBuilder.applyPicks(source, ['medicine']);
    expect(source.system.rules.map((r: any) => r.selection)).toEqual([
      'medicine',
      undefined,
      'arcana',
      undefined,
    ]);
  });

  it('answers a choice from an inline list with a pick that is one of its values', () => {
    const source = {
      system: {
        rules: [
          {
            key: 'ChoiceSet',
            flag: 'skill',
            choices: [{ value: 'deception' }, { value: 'diplomacy' }],
          },
          {
            key: 'ChoiceSet',
            rollOption: 'predatory',
            choices: [{ value: 'claw' }, { value: 'jaws' }],
          },
          { key: 'ChoiceSet', flag: 'other', choices: [{ value: 'x' }] },
        ],
      },
    };
    Sf2eCharacterBuilder.applyPicks(source, ['claw', 'diplomacy']);
    expect(source.system.rules.map((r: any) => r.selection)).toEqual([
      'diplomacy',
      'claw',
      undefined,
    ]);
  });

  it('leaves choices open without picks', () => {
    const source = { system: { rules: [{ key: 'ChoiceSet', choices: { config: 'skills' } }] } };
    Sf2eCharacterBuilder.applyPicks(source, undefined);
    expect((source.system.rules[0] as any).selection).toBeUndefined();
  });
});

describe('spontaneousSlots', () => {
  it('follows the full-caster table: 3 in a new rank, then 4', () => {
    expect(spontaneousSlots(1)).toEqual({ 1: 3 });
    expect(spontaneousSlots(3)).toEqual({ 1: 4, 2: 3 });
    expect(spontaneousSlots(5)).toEqual({ 1: 4, 2: 4, 3: 3 });
    expect(Object.keys(spontaneousSlots(20))).toHaveLength(9);
  });
});
