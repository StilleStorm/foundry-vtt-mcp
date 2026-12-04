/**
 * Starfinder 2e (sf2e system) character builder.
 *
 * Applies a build plan (ancestry, heritage, background, class, choices, boosts, skills,
 * feats, spells and equipment, all given as compendium slugs) to a character actor, the
 * way a player would through the character sheet, but without the choice dialogs.
 *
 * The sf2e system grants ancestry/background/class features while the ABC item is being
 * created, and a feature that asks a question (a ChoiceSet rule element, e.g. the mystic's
 * Connection) opens a dialog unless its rule source already carries a `selection`. The
 * builder therefore creates each ABC item with its grant list emptied, restores the list
 * right after (so later level-ups grant as usual), and creates the granted features itself
 * with the answers filled in. Anything it cannot answer is skipped and reported instead
 * of opening a dialog on the GM's screen.
 *
 * The plan format is not tied to any character builder; see the Demiplane importer in the
 * MCP server for one producer.
 */

export interface Sf2eBuildPlanFeat {
  slug: string;
  name?: string;
  group: string | null;
  level: number | null;
  /** Answers to the feat's own choices, in order (e.g. the skill for Assurance). */
  choices?: string[];
}

export interface Sf2eBuildPlanSpell {
  slug: string;
  name?: string;
  rank: number;
  entry: string | null;
}

export interface Sf2eBuildPlanItem {
  slug: string;
  quantity: number;
  equipped: boolean;
  held: 'primary' | 'offhand' | 'both' | null;
  grade: string | null;
}

export interface Sf2eBuildPlan {
  name: string;
  level: number;
  xp?: number | null;
  heroPoints?: number | null;
  hpCurrent?: number | null;
  focusCurrent?: number | null;
  credits?: number | null;
  upb?: number | null;
  ancestry: string | null;
  heritage: string | null;
  background: string | null;
  class: string | null;
  classFeatureChoices?: string[];
  /** Answers to the class item's own choices (e.g. the envoy's initial skill). */
  classChoices?: string[];
  boosts: { ancestry: string[]; background: string[]; levels: Record<string, string[]> };
  skillSteps: Record<string, number>;
  loreSteps: Record<string, number>;
  feats: Sf2eBuildPlanFeat[];
  spells: Sf2eBuildPlanSpell[];
  spellSlots: Record<string, Record<string, number>>;
  items: Sf2eBuildPlanItem[];
}

export interface Sf2eBuildReport {
  actor: { id: string; name: string } | null;
  dryRun: boolean;
  resolved: { kind: string; slug: string; uuid: string; name: string }[];
  unresolved: { kind: string; slug: string }[];
  /** Items not added because they would ask a question the plan does not answer. */
  needsManualChoice: { item: string; choice: string }[];
  notes: string[];
  stats?: Record<string, unknown>;
  /** Saved portrait and token image paths, when a portrait was imported. */
  images?: { portrait: string; token: string | null };
}

interface IndexEntry {
  uuid: string;
  name: string;
  type: string;
  slug: string;
  tags: string[];
}

const NON_PHYSICAL_TYPES = new Set([
  'action',
  'affliction',
  'ancestry',
  'background',
  'campaignFeature',
  'class',
  'condition',
  'deity',
  'effect',
  'feat',
  'heritage',
  'kit',
  'lore',
  'melee',
  'spell',
  'spellcastingEntry',
]);

const KIND_TYPES: Record<string, (type: string) => boolean> = {
  ancestry: t => t === 'ancestry',
  heritage: t => t === 'heritage',
  background: t => t === 'background',
  class: t => t === 'class',
  feat: t => t === 'feat',
  'class-feature': t => t === 'feat',
  spell: t => t === 'spell',
  item: t => !NON_PHYSICAL_TYPES.has(t),
};

const ATTRIBUTE_KEYS = ['str', 'dex', 'con', 'int', 'wis', 'cha'];

/** PF2e-style slug: lower case, apostrophes dropped, everything else to single dashes. */
export function sluggify(text: string): string {
  return text
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * Slug variants to try, most specific first. Character builders often decorate
 * compendium slugs: "-rm" (remastered), "-sf" (Starfinder version of a Pathfinder
 * item) or "-<class>" (class-specific copy of a shared feat).
 */
export function slugCandidates(
  slug: string,
  name: string | undefined,
  classSlug: string | null
): string[] {
  const out = [slug, slug.replace(/-(rm|sf)$/, '')];
  if (classSlug) out.push(slug.replace(new RegExp(`-${classSlug}$`), ''));
  if (name) out.push(sluggify(name));
  return [...new Set(out.filter(Boolean))];
}

/**
 * Assign chosen attributes to boost slots. Slots with fewer options are filled first so
 * a restricted slot ("con or wis") is not used up by a free one.
 */
/**
 * Spell slots of a spontaneous full caster (mystic, sorcerer-style) at a level: ranks up
 * to half the level rounded up, 3 slots in a rank gained this level and 4 after that.
 * The rulebooks' table is not in the system data, and Demiplane only stores the slots a
 * sheet has used, so this is the maximum; the sheet's counts give the current value.
 */
export function spontaneousSlots(level: number): Record<number, number> {
  const slots: Record<number, number> = {};
  const highest = Math.min(9, Math.ceil(level / 2));
  for (let rank = 1; rank <= highest; rank++) slots[rank] = level >= 2 * rank ? 4 : 3;
  return slots;
}

export function assignBoosts(
  slots: Record<string, { value: string[]; selected?: string | null }>,
  chosen: string[]
): Record<string, string> {
  const remaining = [...chosen];
  const result: Record<string, string> = {};
  const open = Object.entries(slots)
    .filter(([, slot]) => slot.value.length > 1)
    .sort(([, a], [, b]) => a.value.length - b.value.length);
  for (const [key, slot] of open) {
    const pick = remaining.find(attr => slot.value.includes(attr));
    if (!pick) continue;
    remaining.splice(remaining.indexOf(pick), 1);
    result[key] = pick;
  }
  return result;
}

export class Sf2eCharacterBuilder {
  private index: Map<string, IndexEntry[]> | null = null;
  private report: Sf2eBuildReport;
  private docCache = new Map<string, any>();

  constructor(
    private plan: Sf2eBuildPlan,
    private options: { dryRun: boolean }
  ) {
    this.report = {
      actor: null,
      dryRun: options.dryRun,
      resolved: [],
      unresolved: [],
      needsManualChoice: [],
      notes: [],
    };
  }

  /** Index every Item compendium of the active system, system packs first. */
  private async buildIndex(): Promise<Map<string, IndexEntry[]>> {
    if (this.index) return this.index;
    const systemId = (game as any).system.id;
    const packs = Array.from((game as any).packs as any[])
      .filter(
        p =>
          p.documentName === 'Item' &&
          (p.metadata.system === undefined || p.metadata.system === systemId)
      )
      .sort(
        (a, b) =>
          Number(b.metadata.packageName === systemId) - Number(a.metadata.packageName === systemId)
      );
    const index = new Map<string, IndexEntry[]>();
    for (const pack of packs) {
      const entries = await pack.getIndex({ fields: ['system.slug', 'system.traits.otherTags'] });
      for (const e of entries) {
        const slug = (e.system?.slug as string) || sluggify(e.name);
        const entry: IndexEntry = {
          uuid: e.uuid ?? `Compendium.${pack.collection}.Item.${e._id}`,
          name: e.name,
          type: e.type,
          slug,
          tags: e.system?.traits?.otherTags ?? [],
        };
        const list = index.get(slug) ?? [];
        list.push(entry);
        index.set(slug, list);
      }
    }
    this.index = index;
    return index;
  }

  private async resolve(kind: string, slug: string, name?: string): Promise<IndexEntry | null> {
    const index = await this.buildIndex();
    const typeOk = KIND_TYPES[kind] ?? (() => true);
    for (const candidate of slugCandidates(slug, name, this.plan.class)) {
      const hit = (index.get(candidate) ?? []).find(e => typeOk(e.type));
      if (hit) {
        this.report.resolved.push({ kind, slug, uuid: hit.uuid, name: hit.name });
        return hit;
      }
    }
    this.report.unresolved.push({ kind, slug });
    return null;
  }

  private async getSource(uuid: string): Promise<any> {
    let doc = this.docCache.get(uuid);
    if (!doc) {
      doc = await (globalThis as any).fromUuid(uuid);
      if (doc) this.docCache.set(uuid, doc);
    }
    if (!doc) return null;
    const source = doc.toObject();
    delete source._id;
    source._stats = { ...(source._stats ?? {}), compendiumSource: uuid };
    return source;
  }

  /**
   * Fill in ChoiceSet answers on an item source (and on items it grants) from the
   * features the plan chose. Returns the questions that could not be answered.
   */
  private async answerChoices(source: any, answers: IndexEntry[], depth = 0): Promise<string[]> {
    const unanswered: string[] = [];
    const rules: any[] = source.system?.rules ?? [];
    const selections: Record<string, string> = {};
    for (const rule of rules) {
      if (rule.key !== 'ChoiceSet' || rule.selection !== undefined) continue;
      const filters: unknown[] = Array.isArray(rule.choices?.filter) ? rule.choices.filter : [];
      const tags = filters
        .filter((f): f is string => typeof f === 'string' && f.startsWith('item:tag:'))
        .map(f => f.slice('item:tag:'.length));
      const answer =
        tags.length > 0 ? answers.find(a => tags.every(t => a.tags.includes(t))) : undefined;
      if (answer) {
        rule.selection = answer.uuid;
        if (rule.flag) selections[rule.flag] = answer.uuid;
      } else {
        unanswered.push(rule.flag ?? rule.prompt ?? 'choice');
      }
    }
    if (depth >= 3) return unanswered;
    // Items this one grants are created inside the same operation: check their questions
    // too, and pass answers down through GrantItem's preselectChoices.
    for (const rule of rules) {
      if (rule.key !== 'GrantItem' || typeof rule.uuid !== 'string') continue;
      const flagRef = /^\{item\|flags\.(?:system|sf2e|pf2e)\.rulesSelections\.([^}]+)\}$/.exec(
        rule.uuid
      );
      const uuid = flagRef
        ? selections[flagRef[1]]
        : rule.uuid.startsWith('Compendium.')
          ? rule.uuid
          : null;
      if (!uuid) continue;
      const granted = await this.getSource(uuid);
      if (!granted) continue;
      const before = JSON.stringify(granted.system?.rules ?? []);
      const nested = await this.answerChoices(granted, answers, depth + 1);
      unanswered.push(...nested.map(q => `${granted.name}: ${q}`));
      if (JSON.stringify(granted.system?.rules ?? []) !== before) {
        rule.preselectChoices = { ...(rule.preselectChoices ?? {}) };
        for (const r of granted.system.rules) {
          if (r.key === 'ChoiceSet' && r.flag && r.selection)
            rule.preselectChoices[r.flag] = r.selection;
        }
      }
    }
    return unanswered;
  }

  /**
   * Answer an item's own open choices with the picks recorded on the sheet: a choice from
   * a config list (skills, attributes...) takes the next pick in order; a choice from an
   * inline list (Predatory: claw or jaws) takes the first pick that is one of its values.
   * Choices filtered by item tags are left to answerChoices.
   */
  static applyPicks(source: any, picks: string[] | undefined): void {
    if (!picks?.length) return;
    const queue = [...picks];
    for (const rule of source.system?.rules ?? []) {
      if (rule.key !== 'ChoiceSet' || rule.selection !== undefined) continue;
      if (Array.isArray(rule.choices)) {
        const values = rule.choices.map((c: any) => c?.value).filter((v: any) => v != null);
        const at = queue.findIndex(p => values.includes(p));
        if (at >= 0) rule.selection = queue.splice(at, 1)[0];
        continue;
      }
      if (typeof rule.choices?.config !== 'string') continue;
      const pick = queue.shift();
      if (pick === undefined) break;
      rule.selection = pick;
    }
  }

  /** Create items one batch at a time, skipping (and reporting) any that would prompt. */
  private async createItems(actor: any, sources: any[], answers: IndexEntry[]): Promise<any[]> {
    const ready: any[] = [];
    for (const source of sources) {
      const unanswered = await this.answerChoices(source, answers);
      if (unanswered.length > 0) {
        for (const q of unanswered)
          this.report.needsManualChoice.push({ item: source.name, choice: q });
        continue;
      }
      ready.push(source);
    }
    if (ready.length === 0 || this.options.dryRun) return [];
    return actor.createEmbeddedDocuments('Item', ready, { render: false });
  }

  /** Create an ancestry/heritage/background/class item and its granted features. */
  private async createAbc(
    actor: any,
    entry: IndexEntry,
    answers: IndexEntry[],
    boosts?: string[],
    picks?: string[]
  ): Promise<void> {
    const source = await this.getSource(entry.uuid);
    if (!source) return;
    Sf2eCharacterBuilder.applyPicks(source, picks);
    if (boosts && source.system?.boosts) {
      for (const [key, attr] of Object.entries(assignBoosts(source.system.boosts, boosts))) {
        source.system.boosts[key].selected = attr;
      }
    }
    const grants: Record<string, any> = source.system?.items ?? {};
    if (source.system) source.system.items = {};
    const [created] = await this.createItems(actor, [source], answers);
    if (!created) return;
    if (Object.keys(grants).length > 0) {
      await created.update({ 'system.items': grants }, { render: false });
    }
    await this.createItems(actor, await this.grantedFeatures(grants, created.id), answers);
  }

  /** Sources for the features an ABC item grants up to the plan's level. */
  private async grantedFeatures(
    grants: Record<string, any>,
    location: string | null
  ): Promise<any[]> {
    const features: any[] = [];
    for (const grant of Object.values(grants)) {
      if (typeof grant?.uuid !== 'string') continue;
      const level = typeof grant.level === 'number' ? grant.level : 1;
      if (level > this.plan.level) continue;
      const feature = await this.getSource(grant.uuid);
      if (!feature) continue;
      if (feature.type === 'feat') {
        if (feature.system?.category === 'classfeature') {
          feature.system.level = { ...feature.system.level, value: level };
        }
        feature.system.location = location;
      }
      features.push(feature);
    }
    return features;
  }

  async build(actor: any): Promise<Sf2eBuildReport> {
    const plan = this.plan;
    if (actor) this.report.actor = { id: actor.id, name: actor.name };

    // Resolve everything first so a dry run reports the full picture.
    const abc: Record<string, IndexEntry | null> = {};
    for (const kind of ['ancestry', 'heritage', 'background', 'class'] as const) {
      abc[kind] = plan[kind] ? await this.resolve(kind, plan[kind]) : null;
    }
    const answers: IndexEntry[] = [];
    for (const slug of plan.classFeatureChoices ?? []) {
      const hit = await this.resolve('class-feature', slug);
      if (hit) answers.push(hit);
    }
    const feats: { plan: Sf2eBuildPlanFeat; entry: IndexEntry }[] = [];
    for (const feat of plan.feats) {
      const hit = await this.resolve('feat', feat.slug, feat.name);
      if (hit) feats.push({ plan: feat, entry: hit });
    }
    const spells: { plan: Sf2eBuildPlanSpell; entry: IndexEntry }[] = [];
    for (const spell of plan.spells) {
      const hit = await this.resolve('spell', spell.slug, spell.name);
      if (hit) spells.push({ plan: spell, entry: hit });
    }
    const items: { plan: Sf2eBuildPlanItem; entry: IndexEntry }[] = [];
    for (const item of plan.items) {
      const hit = await this.resolve('item', item.slug);
      if (hit) items.push({ plan: item, entry: hit });
    }

    if (this.options.dryRun || !actor) {
      // Report the questions the build would hit, without creating anything.
      const sources: any[] = [];
      const picks = new Map<IndexEntry | null, string[] | undefined>(
        feats.map(f => [f.entry, f.plan.choices])
      );
      if (abc.class) picks.set(abc.class, plan.classChoices);
      for (const entry of [...Object.values(abc), ...feats.map(f => f.entry)]) {
        const source = entry ? await this.getSource(entry.uuid) : null;
        if (!source) continue;
        Sf2eCharacterBuilder.applyPicks(source, picks.get(entry));
        sources.push(source, ...(await this.grantedFeatures(source.system?.items ?? {}, null)));
      }
      await this.createItems(null, sources, answers);
      return this.report;
    }

    // 1. Level first: features above the actor's level are not granted.
    const levelBoosts: Record<string, string[]> = {};
    for (const [lvl, attrs] of Object.entries(plan.boosts.levels)) {
      levelBoosts[lvl] = attrs.filter(a => ATTRIBUTE_KEYS.includes(a));
    }
    // The token follows the character: its name, and the portrait if the token still has
    // the default picture.
    const tokenSrc: string = actor.prototypeToken?.texture?.src ?? '';
    const portrait: string = actor.img ?? '';
    const isDefault = (src: string) => !src || /default-icons|mystery-man/.test(src);
    await actor.update(
      {
        name: plan.name,
        'prototypeToken.name': plan.name,
        // A player character's token: linked to the actor (damage and conditions reach
        // the sheet), with vision, on the party's side.
        'prototypeToken.actorLink': true,
        'prototypeToken.sight.enabled': true,
        'prototypeToken.disposition': 1,
        ...(isDefault(tokenSrc) && !isDefault(portrait)
          ? { 'prototypeToken.texture.src': portrait }
          : {}),
        'system.details.level.value': plan.level,
        ...(plan.xp != null ? { 'system.details.xp.value': plan.xp } : {}),
        'system.build.attributes.boosts': levelBoosts,
      },
      { render: false }
    );

    // 2. Ancestry, heritage, background, class.
    if (abc.ancestry) await this.createAbc(actor, abc.ancestry, answers, plan.boosts.ancestry);
    if (abc.heritage) await this.createAbc(actor, abc.heritage, answers);
    if (abc.background)
      await this.createAbc(actor, abc.background, answers, plan.boosts.background);
    if (abc.class) await this.createAbc(actor, abc.class, answers, undefined, plan.classChoices);

    // 3. Skill training, before feats: some feats only accept a trained skill (Assurance).
    const skillKeys = new Set(Object.keys((CONFIG as any).PF2E?.skills ?? {}));
    const skillUpdate: Record<string, number> = {};
    for (const [skill, steps] of Object.entries(plan.skillSteps)) {
      if (skillKeys.has(skill)) skillUpdate[`system.skills.${skill}.rank`] = Math.min(4, steps);
      else this.report.unresolved.push({ kind: 'skill', slug: skill });
    }
    if (Object.keys(skillUpdate).length > 0) await actor.update(skillUpdate, { render: false });

    // 4. Feats in their slots (skip ones a feature already granted).
    const have = (uuid: string) =>
      Array.from(actor.items as any[]).some(
        i => i._stats?.compendiumSource === uuid || i.sourceId === uuid
      );
    const featSources: any[] = [];
    for (const { plan: feat, entry } of feats) {
      if (have(entry.uuid)) {
        this.report.notes.push(`${entry.name}: already granted by another feature`);
        continue;
      }
      const source = await this.getSource(entry.uuid);
      if (!source) continue;
      if (feat.group && feat.level) {
        source.system.location = `${feat.group}-${feat.level}`;
        source.system.level = { ...source.system.level, taken: feat.level };
      }
      Sf2eCharacterBuilder.applyPicks(source, feat.choices);
      featSources.push(source);
    }
    await this.createItems(actor, featSources, answers);

    // 5. Lores, after feats: Additional Lore adds some.
    const lores: any[] = [];
    for (const [name, steps] of Object.entries(plan.loreSteps)) {
      const existing = Array.from(actor.items as any[]).find(
        i => i.type === 'lore' && i.name === name
      );
      if (existing) await existing.update({ 'system.proficient.value': Math.min(4, steps) });
      else
        lores.push({ type: 'lore', name, system: { proficient: { value: Math.min(4, steps) } } });
    }
    for (const lore of this.additionalLores(actor)) {
      const existing = Array.from(actor.items as any[]).find(
        i => i.type === 'lore' && i.name === lore.name
      );
      const planned = lores.find(l => l.name === lore.name);
      if (planned)
        planned.system.proficient.value = Math.max(planned.system.proficient.value, lore.rank);
      else if (existing) {
        if (existing.system.proficient.value < lore.rank) {
          await existing.update({ 'system.proficient.value': lore.rank });
        }
      } else
        lores.push({ type: 'lore', name: lore.name, system: { proficient: { value: lore.rank } } });
      this.report.notes.push(`${lore.name} added from Additional Lore`);
    }
    if (lores.length > 0) await actor.createEmbeddedDocuments('Item', lores, { render: false });

    // 6. Spellcasting.
    await this.buildSpellcasting(actor, spells);

    // 7. Equipment.
    const itemSources: any[] = [];
    for (const { plan: item, entry } of items) {
      const source = await this.getSource(entry.uuid);
      if (!source) continue;
      source.system.quantity = item.quantity;
      if (item.grade && 'grade' in source.system) source.system.grade = item.grade;
      const usage: string = source.system.usage?.value ?? '';
      const equipped: any = { ...(source.system.equipped ?? {}), carryType: 'worn', handsHeld: 0 };
      if (item.equipped) {
        if (usage === 'implanted') equipped.carryType = 'implanted';
        else if (item.held) {
          equipped.carryType = 'held';
          equipped.handsHeld = item.held === 'both' || usage.includes('two-hands') ? 2 : 1;
        }
        if (source.type === 'armor') equipped.inSlot = true;
      } else if (source.type === 'armor') {
        equipped.inSlot = false;
      }
      source.system.equipped = equipped;
      itemSources.push(source);
    }
    await this.createItems(actor, itemSources, answers);
    if (plan.credits || plan.upb) {
      try {
        await actor.inventory.addCurrency({ credits: plan.credits ?? 0, upb: plan.upb ?? 0 });
      } catch (error) {
        this.report.notes.push(
          `Currency not added: ${error instanceof Error ? error.message : error}`
        );
      }
    }

    // 7. Current values last, once maxima are known.
    const current: Record<string, unknown> = {};
    if (plan.heroPoints != null) current['system.resources.heroPoints.value'] = plan.heroPoints;
    if (plan.focusCurrent != null) current['system.resources.focus.value'] = plan.focusCurrent;
    if (plan.hpCurrent != null) {
      current['system.attributes.hp.value'] = Math.min(
        plan.hpCurrent,
        actor.system.attributes.hp.max
      );
    }
    if (Object.keys(current).length > 0) await actor.update(current);

    this.report.stats = this.collectStats(actor);
    return this.report;
  }

  /**
   * Additional Lore only describes its effect: "choose a Lore; trained, plus a skill
   * increase to it at 3rd, 7th and 15th level". When another feat grants it for a named
   * Lore ("the Additional Lore general feat for Pahtra Lore"), that Lore is known.
   */
  private additionalLores(actor: any): { name: string; rank: number }[] {
    const feats = Array.from(actor.items as any[]).filter(i => i.type === 'feat');
    const rank = Math.min(4, 1 + [3, 7, 15].filter(l => this.plan.level >= l).length);
    const out: { name: string; rank: number }[] = [];
    for (const feat of feats.filter(i => i.slug === 'additional-lore')) {
      const flags = feat.flags ?? {};
      const grantedBy = flags.sf2e?.grantedBy ?? flags.pf2e?.grantedBy ?? flags.system?.grantedBy;
      const parentId = grantedBy?.id;
      const parent = parentId ? actor.items.get(parentId) : null;
      const text: string = parent?.system?.description?.value ?? '';
      const match = /Additional Lore(?:\})?\s*general feat for ([A-Z][\w'’ -]*? Lore)/.exec(text);
      if (match) out.push({ name: match[1], rank });
      else this.report.notes.push(`${feat.name}: choose its Lore by hand`);
    }
    return out;
  }

  /** The chosen connection-style class feature (tagged "<class>-connection"), if any. */
  private connectionFeature(actor: any): any {
    return Array.from(actor.items as any[]).find(
      i =>
        i.type === 'feat' &&
        (i.system.traits?.otherTags ?? []).some((t: string) => t.endsWith('-connection'))
    );
  }

  /**
   * One spellcasting entry per spellcasting feature in the plan, plus a focus entry for
   * focus spells the class grants through its features.
   */
  private async buildSpellcasting(
    actor: any,
    spells: { plan: Sf2eBuildPlanSpell; entry: IndexEntry }[]
  ): Promise<void> {
    const hasRepertoire = Array.from(actor.items as any[]).some(i => i.slug === 'spell-repertoire');
    const classItem = actor.class;
    const attribute: string =
      classItem?.system?.keyAbility?.selected ?? actor.system.details?.keyability?.value ?? 'int';
    const classSlug = this.plan.class ?? '';
    const tradition: string | undefined =
      actor.flags?.system?.[classSlug]?.tradition ?? actor.flags?.sf2e?.[classSlug]?.tradition;
    if (spells.length > 0 && !tradition) {
      this.report.notes.push(
        'Spell tradition not found on the actor; spellcasting entry set to arcane, check it'
      );
    }
    const traditionKey = tradition ?? 'arcane';
    const label = traditionKey.charAt(0).toUpperCase() + traditionKey.slice(1);

    const entryKeys = new Set(spells.map(s => s.plan.entry ?? ''));
    for (const key of Object.keys(this.plan.spellSlots)) entryKeys.add(key);
    // Spells chosen through feats (entry null) join the class's own entry.
    const mainKey = [...entryKeys].find(k => k) ?? '';
    const entryIds = new Map<string, string>();
    for (const key of entryKeys) {
      if (!key) continue;
      const slots: Record<string, { max: number; value: number }> = {};
      const current = this.plan.spellSlots[key] ?? {};
      if (hasRepertoire && key === mainKey) {
        for (const [rank, max] of Object.entries(spontaneousSlots(this.plan.level))) {
          const value = current[rank];
          slots[`slot${rank}`] = { max, value: value === undefined ? max : Math.min(value, max) };
        }
      } else {
        for (const [rank, count] of Object.entries(current)) {
          slots[`slot${rank}`] = { max: count, value: count };
        }
      }
      const [entry] = await actor.createEmbeddedDocuments(
        'Item',
        [
          {
            type: 'spellcastingEntry',
            name: `${label} ${hasRepertoire ? 'Spontaneous' : 'Prepared'} Spells`,
            system: {
              ability: { value: attribute },
              tradition: { value: traditionKey },
              prepared: { value: hasRepertoire ? 'spontaneous' : 'prepared' },
              proficiency: { value: 1 },
              slots,
            },
          },
        ],
        { render: false }
      );
      entryIds.set(key, entry.id);
    }

    const spellSources: any[] = [];
    for (const { plan: spell, entry } of spells) {
      const entryId = entryIds.get(spell.entry ?? mainKey);
      if (!entryId) continue;
      const source = await this.getSource(entry.uuid);
      if (!source) continue;
      source.system.location = { value: entryId };
      const base = source.system.level?.value ?? 1;
      if (spell.rank > 0 && spell.rank > base) source.system.location.heightenedLevel = spell.rank;
      spellSources.push(source);
    }

    // Spells a connection adds to the repertoire at each rank ("cantrip: <spell>;
    // 1st: <spell>; ..." in its text), up to the highest rank the character can cast.
    const connection = this.connectionFeature(actor);
    const mainEntryId = entryIds.get(mainKey);
    const connectionText: string = connection?.system?.description?.value ?? '';
    const listStart = connectionText.indexOf('Connection Spells');
    if (mainEntryId && listStart >= 0) {
      const maxRank = Math.max(
        0,
        ...Object.keys(this.plan.spellSlots[mainKey] ?? {}).map(Number),
        ...Object.keys(hasRepertoire ? spontaneousSlots(this.plan.level) : {}).map(Number)
      );
      const listEnd = connectionText.indexOf('Epiphany', listStart);
      const list = connectionText.slice(listStart, listEnd >= 0 ? listEnd : undefined);
      const pattern = /(cantrip|(\d+)(?:st|nd|rd|th)):\s*@UUID\[([^\]]+)\]/g;
      for (let m = pattern.exec(list); m; m = pattern.exec(list)) {
        const rank = m[2] ? Number(m[2]) : 0;
        const uuid = m[3];
        if (rank > maxRank) continue;
        const already = spellSources.some(
          s =>
            s._stats?.compendiumSource === uuid && (s.system.location.heightenedLevel ?? 0) === rank
        );
        if (already) continue;
        const source = await this.getSource(uuid);
        if (!source) continue;
        source.system.location = { value: mainEntryId };
        if (rank > (source.system.level?.value ?? 1)) source.system.location.heightenedLevel = rank;
        spellSources.push(source);
        this.report.notes.push(`Connection spell ${source.name} added from ${connection.name}`);
      }
    }

    // Focus spells granted by a chosen class feature ("initial: <spell>" in its text).
    if (actor.items.some((i: any) => i.slug === 'initial-epiphany')) {
      const match = connection
        ? /initial:\s*@UUID\[([^\]]+)\]/.exec(connection.system.description?.value ?? '')
        : null;
      const focus = match ? await this.getSource(match[1]) : null;
      if (focus) {
        const [focusEntry] = await actor.createEmbeddedDocuments(
          'Item',
          [
            {
              type: 'spellcastingEntry',
              name: `${label} Focus Spells`,
              system: {
                ability: { value: attribute },
                tradition: { value: traditionKey },
                prepared: { value: 'focus' },
                proficiency: { value: 1 },
              },
            },
          ],
          { render: false }
        );
        focus.system.location = { value: focusEntry.id };
        spellSources.push(focus);
        this.report.notes.push(`Focus spell ${focus.name} added from ${connection.name}`);
      }
    }
    if (spellSources.length > 0)
      await actor.createEmbeddedDocuments('Item', spellSources, { render: false });
  }

  private collectStats(actor: any): Record<string, unknown> {
    const num = (v: any) => (typeof v === 'number' ? v : null);
    const skills: Record<string, number | null> = {};
    for (const [key, stat] of Object.entries<any>(actor.skills ?? {})) {
      if (stat?.rank > 0 || stat?.lore) skills[stat.label ?? key] = num(stat.mod);
    }
    const spellcasting = Array.from(actor.itemTypes?.spellcastingEntry ?? []).map((e: any) => ({
      name: e.name,
      dc: num(e.statistic?.dc?.value),
      attack: num(e.statistic?.mod),
    }));
    const attributes: Record<string, number | null> = {};
    for (const key of ATTRIBUTE_KEYS) attributes[key] = num(actor.system.abilities?.[key]?.mod);
    return {
      level: actor.level,
      attributes,
      ac: num(actor.armorClass?.value ?? actor.system.attributes?.ac?.value),
      hp: {
        value: num(actor.system.attributes.hp.value),
        max: num(actor.system.attributes.hp.max),
      },
      saves: {
        fortitude: num(actor.saves?.fortitude?.mod),
        reflex: num(actor.saves?.reflex?.mod),
        will: num(actor.saves?.will?.mod),
      },
      perception: num(actor.perception?.mod),
      speed: num(
        actor.system.movement?.speeds?.land?.value ?? actor.system.attributes?.speed?.value
      ),
      classDC: num(actor.classDC?.dc?.value),
      skills,
      spellcasting,
    };
  }
}
