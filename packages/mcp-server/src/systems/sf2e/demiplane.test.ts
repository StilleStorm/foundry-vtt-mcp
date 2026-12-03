/**
 * Demiplane character import: link validation, page extraction and build planning.
 *
 * The fixture is a real shared Starfinder 2e sheet (a level 3 pahtra mystic) with the
 * free-text biography and avatar removed.
 */

import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import {
  extractDemiplaneCharacter,
  fetchDemiplaneCharacter,
  fetchDemiplanePortrait,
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

  it('reads identity and sheet state', () => {
    expect(plan).toMatchObject({
      name: 'Cahnex',
      level: 3,
      xp: 785,
      heroPoints: 1,
      hpCurrent: 26,
      focusCurrent: 1,
      credits: 1241,
      ancestry: 'pahtra',
      heritage: 'meyels-chosen-pahtra',
      background: 'wayfinder',
      class: 'mystic',
      classFeatureChoices: ['healing-mystic'],
    });
  });

  it('sorts attribute boosts by source', () => {
    expect(plan.boosts).toEqual({
      ancestry: ['wis'],
      background: ['wis', 'int'],
      levels: { '1': ['dex', 'int', 'con', 'wis'] },
    });
  });

  it('counts skill and lore steps', () => {
    expect(plan.skillSteps).toMatchObject({ medicine: 2, nature: 1, occultism: 1, arcana: 1 });
    expect(plan.loreSteps).toEqual({ 'Life Science Lore': 1 });
  });

  it('places feats in their slots', () => {
    expect(plan.feats).toEqual([
      { slug: 'pahtra-lore', name: 'Pahtra Lore', group: 'ancestry', level: 1 },
      { slug: 'cantrip-expansion-mystic', name: 'Cantrip Expansion', group: 'class', level: 2 },
      { slug: 'unmistakable-lore-rm', name: 'Unmistakable Lore', group: 'skill', level: 2 },
      {
        slug: 'untrained-improvisation-rm',
        name: 'Untrained Improvisation',
        group: 'general',
        level: 3,
      },
    ]);
  });

  it('reads spells with their ranks and the slot counts', () => {
    const byRank = (r: number) =>
      plan.spells
        .filter(s => s.rank === r)
        .map(s => s.slug)
        .sort();
    expect(byRank(0)).toEqual(
      ['eldritch-lance', 'guidance-rm', 'reorient', 'ricochet', 'shield-rm', 'stumble'].sort()
    );
    expect(byRank(2)).toEqual(['darkness-rm', 'soul-surge']);
    expect(plan.spellSlots).toEqual({ 'mystic-spellcasting': { '1': 4, '2': 3 } });
  });

  it('reads items with equipped state, hands, grade and merged stacks', () => {
    const item = (slug: string) => plan.items.filter(i => i.slug === slug);
    expect(item('quilted-armor-sf')).toEqual([
      { slug: 'quilted-armor-sf', quantity: 1, equipped: true, held: null, grade: 'tactical' },
    ]);
    expect(item('laser-pistol')[0]).toMatchObject({ equipped: true, held: 'offhand' });
    expect(item('regenerative-rune-splice')[0]).toMatchObject({ equipped: true });
    expect(item('ultralight-wings-tactical')[0]).toMatchObject({ equipped: false });
    expect(item('medpatch-tactical')).toEqual([
      { slug: 'medpatch-tactical', quantity: 2, equipped: false, held: null, grade: null },
    ]);
    expect(plan.items.some(i => i.slug.startsWith('armor-improvement'))).toBe(false);
    expect(plan.freeTextItems).toBe('[climbing kit, commercial]');
  });

  it('leaves nothing unexplained', () => {
    expect(plan.ignored).toEqual([]);
  });
});

describe('fetchDemiplanePortrait', () => {
  const image = (type: string) =>
    vi.fn(async () => new Response(Buffer.from('img'), { headers: { 'content-type': type } }));

  it('downloads an image from the Demiplane avatar host', async () => {
    const result = await fetchDemiplanePortrait(
      record.avatar_url as string,
      image('image/png') as any
    );
    expect(result).toEqual({ data: Buffer.from('img').toString('base64'), mimeType: 'image/png' });
  });

  it('refuses other hosts and non-images', async () => {
    const fetchImpl = image('image/png');
    await expect(
      fetchDemiplanePortrait('https://example.com/a.png', fetchImpl as any)
    ).rejects.toThrow(/not on a Demiplane image host/);
    await expect(
      fetchDemiplanePortrait('http://demiplane.com/a.png', fetchImpl as any)
    ).rejects.toThrow(/not on a Demiplane image host/);
    expect(fetchImpl).not.toHaveBeenCalled();
    await expect(
      fetchDemiplanePortrait(record.avatar_url as string, image('text/html') as any)
    ).rejects.toThrow(/not a supported image/);
  });
});
