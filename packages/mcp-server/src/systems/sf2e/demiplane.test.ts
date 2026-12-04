/**
 * Demiplane character import: link validation, page extraction and build planning.
 *
 * The fixture is a real shared Starfinder 2e sheet (a level 5 shirren mystic, shared for
 * testing by its owner) with the avatar link replaced and account fields dropped. Gear and
 * sheet values are tested with a small made-up record, since that character has no gear.
 */

import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import {
  extractDemiplaneCharacter,
  fetchDemiplaneCharacter,
  fetchDemiplanePortrait,
  sniffImageType,
  parseDemiplaneUrl,
  planFromDemiplane,
  type DemiplaneCharacterRecord,
} from './demiplane.js';

const record = JSON.parse(
  readFileSync(new URL('./fixtures/demiplane-sf2e-mystic.json', import.meta.url), 'utf8')
) as DemiplaneCharacterRecord;

const ID = record.uuid;
const URL_ = `https://app.demiplane.com/nexus/starfinder2e/character-sheet/${ID}`;
const source = { url: URL_, nexus: 'starfinder2e', characterId: ID };

/** Wrap a record the way Demiplane's page does: split across flight chunks. */
function pageFor(rec: unknown): string {
  const payload = `1:["$","div",null,{"character":${JSON.stringify(rec)}}]`;
  const half = Math.floor(payload.length / 2);
  return [payload.slice(0, half), payload.slice(half)]
    .map(chunk => `<script>self.__next_f.push([1,${JSON.stringify(chunk)}])</script>`)
    .join('\n');
}

describe('parseDemiplaneUrl', () => {
  it('accepts a sheet link and drops tracking parameters', () => {
    expect(parseDemiplaneUrl(`${URL_}?fbclid=abc`)).toEqual(source);
  });

  it('rejects other links', () => {
    expect(() => parseDemiplaneUrl('https://example.com/character/1')).toThrow(/Demiplane/);
  });
});

describe('extractDemiplaneCharacter', () => {
  it('finds the character record across flight chunks', () => {
    const found = extractDemiplaneCharacter(pageFor(record), ID);
    expect(found.data.engines).toHaveLength(record.data.engines.length);
  });

  it('explains when the page has no shared character', () => {
    expect(() => extractDemiplaneCharacter('<html></html>', ID)).toThrow(/private, removed/);
  });
});

describe('fetchDemiplaneCharacter', () => {
  it('fetches the normalised link and reports HTTP errors', async () => {
    const ok = vi.fn(async () => new Response(pageFor(record), { status: 200 }));
    const result = await fetchDemiplaneCharacter(`${URL_}?x=1`, ok as any);
    expect((ok.mock.calls[0] as any[])[0]).toBe(URL_);
    expect(result.record.uuid).toBe(ID);

    const missing = vi.fn(async () => new Response('', { status: 404 }));
    await expect(fetchDemiplaneCharacter(URL_, missing as any)).rejects.toThrow(/HTTP 404/);
  });
});

describe('planFromDemiplane', () => {
  const plan = planFromDemiplane(record, source);

  it('reads the identity and the builder choices', () => {
    expect(plan).toMatchObject({
      name: "Va'Zha",
      level: 5,
      ancestry: 'shirren',
      heritage: 'winged-shirren',
      background: 'dream-prophet',
      class: 'mystic',
      classFeatureChoices: ['healing-mystic'],
      portraitUrl: record.avatar_url,
    });
  });

  it('sorts attribute boosts by source', () => {
    expect(plan.boosts).toEqual({
      ancestry: ['str'],
      background: ['wis', 'cha'],
      levels: { '1': ['wis', 'int', 'con', 'str'], '5': ['wis', 'con', 'str', 'cha'] },
    });
  });

  it('counts skill steps', () => {
    expect(plan.skillSteps).toEqual({
      society: 1,
      religion: 1,
      survival: 1,
      medicine: 2,
      nature: 1,
      occultism: 1,
    });
    expect(plan.loreSteps).toEqual({});
  });

  it('places feats in their slots, with choices made inside a feat', () => {
    expect(plan.feats).toEqual([
      { slug: 'communalism', name: 'Communalism', group: 'ancestry', level: 1 },
      { slug: 'spot-healing', name: 'Spot Healing', group: 'class', level: 2 },
      {
        slug: 'assurance-rm',
        name: 'Assurance',
        group: 'skill',
        level: 2,
        choices: ['medicine'],
      },
      {
        slug: 'untrained-improvisation-rm',
        name: 'Untrained Improvisation',
        group: 'general',
        level: 3,
      },
      { slug: 'waste-not', name: 'Waste Not', group: 'class', level: 4 },
      { slug: 'ward-medic-rm', name: 'Ward Medic', group: 'skill', level: 4 },
      { slug: 'eager-assistant', name: 'Eager Assistant', group: 'ancestry', level: 5 },
    ]);
  });

  it('reads spells with their ranks, including a spell taken at two ranks', () => {
    const byRank = (r: number) =>
      plan.spells
        .filter(s => s.rank === r)
        .map(s => s.slug)
        .sort();
    expect(byRank(0)).toEqual(['divine-lance-rm', 'guidance-rm', 'shield-rm', 'vitality-lash-rm']);
    expect(byRank(1)).toEqual(['bless-rm', 'infuse-vitality-rm', 'wisp-ally']);
    expect(byRank(2)).toEqual(['enhance-weapon', 'heal-rm', 'protection-rm']);
    expect(byRank(3)).toEqual(['heal-rm', 'motivating-ringtone']);
    expect(plan.spells.every(s => s.entry === 'mystic-spellcasting')).toBe(true);
  });

  it('leaves nothing unexplained', () => {
    expect(plan.ignored).toEqual([]);
    expect(plan.items).toEqual([]);
  });
});

describe('planFromDemiplane: sheet state and gear', () => {
  // A made-up record with the engine shapes Demiplane uses for gear and sheet values.
  const engine = (id: string, slug: string, args: Record<string, unknown> = {}) => ({
    id: `e-${id}`,
    demiplaneEngineId: id,
    name: `tabula/item/${slug}.eng`,
    type: 'DemiplaneEngine',
    args: { id: null, slug, sourceRow: 'manual-sheet-drawer', ...args },
  });
  const custom = (name: string, value: unknown) => ({
    id: `custom_${name}`,
    demiplaneEngineId: `c-${name}`,
    name,
    type: 'CustomDemiplaneEngine',
    value,
    args: { id: null },
  });
  const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
  const gear: DemiplaneCharacterRecord = {
    id: 1,
    uuid: ID,
    name: 'Test',
    level: 2,
    data: {
      engines: [
        engine(id(1), 'quilted-armor-sf'),
        engine(id(2), 'armor-improvement-tactical', { parentEngine: id(1) }),
        engine(id(3), 'laser-pistol'),
        engine(id(4), 'medpatch-tactical'),
        engine(id(5), 'medpatch-tactical'),
        engine(id(6), 'ultralight-wings-tactical'),
        custom(`${id(1)}-is-equipped`, 1),
        custom(`${id(6)}-is-equipped`, 0),
        custom('character_hand_offhand_equipped-id', id(3)),
        custom('character_hand_both_equipped-id', 'na'),
        custom('exp', '785'),
        custom('character_hero-points', 1),
        custom('character_hit-points_current', '26'),
        custom('character_focus_current', 1),
        custom('character_currency_credits', '1241'),
        custom('character_spell-feature_mystic-spellcasting_spell-slots_rank-1_current', 4),
        custom('character_other-items-freetext', '[climbing kit, commercial]'),
      ],
    },
  } as unknown as DemiplaneCharacterRecord;
  const plan = planFromDemiplane(gear, source);

  it('reads the sheet values', () => {
    expect(plan).toMatchObject({
      xp: 785,
      heroPoints: 1,
      hpCurrent: 26,
      focusCurrent: 1,
      credits: 1241,
      spellSlots: { 'mystic-spellcasting': { '1': 4 } },
      freeTextItems: '[climbing kit, commercial]',
    });
  });

  it('reads items with equipped state, hands, grade and merged stacks', () => {
    const item = (slug: string) => plan.items.filter(i => i.slug === slug);
    expect(item('quilted-armor-sf')).toEqual([
      { slug: 'quilted-armor-sf', quantity: 1, equipped: true, held: null, grade: 'tactical' },
    ]);
    expect(item('laser-pistol')[0]).toMatchObject({ equipped: true, held: 'offhand' });
    expect(item('ultralight-wings-tactical')[0]).toMatchObject({ equipped: false });
    expect(item('medpatch-tactical')).toEqual([
      { slug: 'medpatch-tactical', quantity: 2, equipped: false, held: null, grade: null },
    ]);
    expect(plan.items.some(i => i.slug.startsWith('armor-improvement'))).toBe(false);
    expect(plan.ignored).toEqual([]);
  });
});

describe('planFromDemiplane: class and generic choices', () => {
  // Engine shapes from an envoy sheet: the class's own skill pick, Predatory's claw/jaws
  // pick (a generic choice under the feat), and a grade upgrade not attached to any item.
  const skill = (slug: string, sourceRow: string) => ({
    id: `s-${slug}`,
    name: 'core/selection/skill/increase/index.eng',
    type: 'DemiplaneEngine',
    args: { id: null, name: slug, slug, sourceRow },
  });
  const choices: DemiplaneCharacterRecord = {
    id: 1,
    uuid: ID,
    name: 'Test',
    level: 1,
    data: {
      engines: [
        { id: 'c', name: 'tabula/class/envoy.eng', type: 'DemiplaneEngine', args: { id: null } },
        skill(
          'diplomacy',
          'cls_x_initial-proficiencies-envoy-y_select-skill-initial-proficiencies-envoy-z'
        ),
        skill('deception', 'skill-training-envoy'),
        {
          id: 'f',
          demiplaneEngineId: 'pred',
          name: 'tabula/feat/predatory.eng',
          type: 'DemiplaneEngine',
          args: { id: null, name: 'Predatory', slug: 'predatory', sourceRow: 'ancestry-feats' },
        },
        {
          id: 'g',
          name: 'shared/selection/generic-choice/index.eng',
          type: 'DemiplaneEngine',
          args: {
            id: null,
            name: 'Claws',
            slug: 'predatory-selection-claw',
            choiceID: 'predatory-selection',
            parentEngine: 'pred',
          },
        },
        {
          id: 'u',
          name: 'tabula/item/armor-improvement-tactical.eng',
          type: 'DemiplaneEngine',
          args: { id: null, slug: 'armor-improvement-tactical' },
        },
      ],
    },
  } as unknown as DemiplaneCharacterRecord;
  const plan = planFromDemiplane(choices, source);

  it("records the class's own skill pick, still counting it as training", () => {
    expect(plan.classChoices).toEqual(['diplomacy']);
    expect(plan.skillSteps).toEqual({ diplomacy: 1, deception: 1 });
  });

  it('gives a generic choice to its feat as the bare value', () => {
    expect(plan.feats[0]).toMatchObject({ slug: 'predatory', choices: ['claw'] });
  });

  it('reports a grade upgrade not attached to an item instead of planning it', () => {
    expect(plan.items).toEqual([]);
    expect(plan.ignored).toEqual([
      'grade upgrade "armor-improvement-tactical" not attached to any item',
    ]);
  });
});

describe('fetchDemiplanePortrait', () => {
  const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
  // Demiplane's image host sends uploads as application/octet-stream.
  const serve = (bytes: Buffer) =>
    vi.fn(
      async () => new Response(bytes, { headers: { 'content-type': 'application/octet-stream' } })
    );

  it('downloads an image from the Demiplane avatar host, typed by its bytes', async () => {
    const result = await fetchDemiplanePortrait(record.avatar_url as string, serve(PNG) as any);
    expect(result).toEqual({ data: PNG.toString('base64'), mimeType: 'image/png' });
  });

  it('refuses other hosts and non-images', async () => {
    const fetchImpl = serve(PNG);
    await expect(
      fetchDemiplanePortrait('https://example.com/a.png', fetchImpl as any)
    ).rejects.toThrow(/not on a Demiplane image host/);
    await expect(
      fetchDemiplanePortrait('http://demiplane.com/a.png', fetchImpl as any)
    ).rejects.toThrow(/not on a Demiplane image host/);
    expect(fetchImpl).not.toHaveBeenCalled();
    await expect(
      fetchDemiplanePortrait(record.avatar_url as string, serve(Buffer.from('<html>')) as any)
    ).rejects.toThrow(/not a PNG, JPEG, GIF or WebP/);
  });
});

describe('sniffImageType', () => {
  it('recognises the supported formats', () => {
    expect(sniffImageType(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
    expect(sniffImageType(Buffer.from('GIF89a'))).toBe('image/gif');
    expect(sniffImageType(Buffer.from('RIFF\0\0\0\0WEBPVP8 '))).toBe('image/webp');
    expect(sniffImageType(Buffer.from('RIFF\0\0\0\0WAVEfmt '))).toBeNull();
  });
});
