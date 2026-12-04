/**
 * Read a Starfinder 2e character from a shared Demiplane character-sheet link and turn
 * it into a build plan the Foundry module can apply.
 *
 * Demiplane renders shared (read-only) sheets server-side: the character record is
 * embedded in the page as React Server Component "flight" chunks
 * (`self.__next_f.push([1,"..."])`), so one anonymous GET is enough. No login or token.
 *
 * The record stores builder choices, not computed statistics: a list of "engines" such
 * as `tabula/class/mystic.eng`, `core/selection/attribute/boost.eng` (with the attribute
 * and the slot it was chosen for), `tabula/feat/<slug>.eng` (with its feat slot), spells,
 * items and sheet state (equipped flags, credits, HP). Foundry computes everything else
 * from the same choices.
 *
 * This is an unofficial integration: Demiplane does not publish this format and may
 * change it at any time.
 */

export const DEMIPLANE_SHEET_URL =
  /^https:\/\/app\.demiplane\.com\/nexus\/(starfinder2e|pathfinder2e)\/character-sheet\/([0-9a-f-]{36})(?:[/?#].*)?$/i;

const ATTRIBUTES: Record<string, string> = {
  strength: 'str',
  dexterity: 'dex',
  constitution: 'con',
  intelligence: 'int',
  wisdom: 'wis',
  charisma: 'cha',
};

export interface DemiplaneEngine {
  id?: string;
  /** Per-instance id; sheet state such as "<id>-is-equipped" refers to it. */
  demiplaneEngineId?: string;
  name: string;
  type?: string;
  value?: unknown;
  args?: Record<string, any> | null;
}

export interface DemiplaneCharacterRecord {
  id: string;
  /** The id used in sheet links. */
  uuid: string;
  name?: string;
  level?: number;
  /** Portrait uploaded by the player. */
  avatar_url?: string | null;
  nexus?: { slug?: string } | null;
  data: { engines: DemiplaneEngine[] };
}

export interface PlannedFeat {
  slug: string;
  name: string;
  /** Feat group of the slot it was taken in: ancestry, class, skill, general or archetype. */
  group: string | null;
  level: number | null;
  /** Answers to the feat's own choices, in order (e.g. the skill for Assurance). */
  choices?: string[];
}

export interface PlannedSpell {
  slug: string;
  name: string;
  /** 0 for cantrips. */
  rank: number;
  /** Spellcasting feature the spell belongs to, e.g. "mystic-spellcasting". */
  entry: string | null;
}

export interface PlannedItem {
  slug: string;
  quantity: number;
  equipped: boolean;
  /** Hand(s) the item is held in, for weapons and other held items. */
  held: 'primary' | 'offhand' | 'both' | null;
  /** Item grade from an attached grade upgrade (e.g. "tactical"). */
  grade: string | null;
}

export interface Sf2eBuildPlan {
  source: { url: string; characterId: string; nexus: string };
  name: string;
  level: number;
  xp: number | null;
  heroPoints: number | null;
  hpCurrent: number | null;
  focusCurrent: number | null;
  credits: number | null;
  upb: number | null;
  ancestry: string | null;
  heritage: string | null;
  background: string | null;
  class: string | null;
  /** Class features chosen in the builder (e.g. a mystic connection). Used to answer choice prompts. */
  classFeatureChoices: string[];
  /** Answers to the class item's own choices (e.g. the envoy's initial skill). */
  classChoices: string[];
  boosts: {
    /** Free ancestry boosts chosen in the builder (fixed ones come from the ancestry). */
    ancestry: string[];
    background: string[];
    /** Level boosts by character level (1, 5, 10, 15, 20). */
    levels: Record<string, string[]>;
  };
  /** Number of training/increase steps chosen per skill slug. */
  skillSteps: Record<string, number>;
  /** Lore skills by name with the number of steps chosen. */
  loreSteps: Record<string, number>;
  feats: PlannedFeat[];
  spells: PlannedSpell[];
  /** Current (= available) spell slots per spellcasting feature and rank. */
  spellSlots: Record<string, Record<string, number>>;
  items: PlannedItem[];
  /** Equipment typed into the sheet's free-text field; cannot be matched automatically. */
  freeTextItems: string | null;
  /** Portrait image link, if the player uploaded one. */
  portraitUrl: string | null;
  /** Engines that were not understood, for reporting. */
  ignored: string[];
}

/** Validate and normalise a Demiplane character-sheet link. */
export function parseDemiplaneUrl(url: string): {
  url: string;
  nexus: string;
  characterId: string;
} {
  const match = DEMIPLANE_SHEET_URL.exec(url.trim());
  if (!match) {
    throw new Error(
      'Not a Demiplane character-sheet link. Expected https://app.demiplane.com/nexus/starfinder2e/character-sheet/<id>'
    );
  }
  const [, nexus, characterId] = match as unknown as [string, string, string];
  return {
    nexus: nexus.toLowerCase(),
    characterId: characterId.toLowerCase(),
    url: `https://app.demiplane.com/nexus/${nexus.toLowerCase()}/character-sheet/${characterId.toLowerCase()}`,
  };
}

/** Return the JSON value that starts at `start` (an object or array), or null. */
function readJsonValue(text: string, start: number): string | null {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
    } else if (ch === '"') inString = true;
    else if (ch === '{' || ch === '[') depth++;
    else if (ch === '}' || ch === ']') {
      depth--;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return null;
}

/**
 * Extract the character record from a Demiplane character-sheet page.
 * Throws when the page has no shared character (private sheet, removed, or a format change).
 */
export function extractDemiplaneCharacter(
  html: string,
  characterId: string
): DemiplaneCharacterRecord {
  const chunks: string[] = [];
  const pushPattern = /self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g;
  for (let m = pushPattern.exec(html); m; m = pushPattern.exec(html)) {
    chunks.push(JSON.parse(m[1]) as string);
  }
  const stream = chunks.join('');
  // The record is an object {"id":"<number>","uuid":"<link id>",...,"data":{"engines":[...]}}.
  // Find the uuid and try the enclosing objects that start with "id", nearest first.
  const marker = `"uuid":"${characterId}"`;
  for (let at = stream.indexOf(marker); at >= 0; at = stream.indexOf(marker, at + marker.length)) {
    let start = stream.lastIndexOf('{"id":', at);
    for (let tries = 0; start >= 0 && tries < 5; tries++) {
      const raw = readJsonValue(stream, start);
      if (raw && start + raw.length > at) {
        try {
          const record = JSON.parse(raw) as DemiplaneCharacterRecord;
          if (record?.uuid === characterId && Array.isArray(record?.data?.engines)) return record;
        } catch {
          // Not the character record; keep looking.
        }
      }
      start = stream.lastIndexOf('{"id":', start - 1);
    }
  }
  throw new Error(
    'Could not find the character data on the Demiplane page. The sheet may be private, removed, or Demiplane changed its page format.'
  );
}

/** Fetch a shared Demiplane sheet and return its character record. */
export async function fetchDemiplaneCharacter(
  url: string,
  fetchImpl: typeof fetch = fetch
): Promise<{ record: DemiplaneCharacterRecord; url: string; nexus: string; characterId: string }> {
  const parsed = parseDemiplaneUrl(url);
  const response = await fetchImpl(parsed.url, {
    headers: { Accept: 'text/html', 'User-Agent': 'foundry-mcp-bridge (character import)' },
    redirect: 'follow',
  });
  if (!response.ok) {
    throw new Error(`Demiplane returned HTTP ${response.status} for ${parsed.url}`);
  }
  const html = await response.text();
  return { record: extractDemiplaneCharacter(html, parsed.characterId), ...parsed };
}

const engineKind = (name: string): { kind: string; slug: string } | null => {
  const m = /^tabula\/([^/]+)\/(.+)\.eng$/.exec(name);
  return m ? { kind: m[1], slug: m[2] } : null;
};

const toNumber = (value: unknown): number | null => {
  const n = typeof value === 'string' ? Number(value) : value;
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
};

/** "mystic-feats-level-2" -> {group: "class", level: 2}; "skill-feat-level-2-rm" -> skill 2. */
function featSlot(
  sourceRow: string | undefined,
  classSlug: string | null
): {
  group: string | null;
  level: number | null;
} {
  if (!sourceRow) return { group: null, level: null };
  const level = /level-(\d+)/.exec(sourceRow);
  const lvl = level ? Number(level[1]) : null;
  if (sourceRow.startsWith('ancestry-feat')) return { group: 'ancestry', level: lvl ?? 1 };
  if (sourceRow.startsWith('skill-feat')) return { group: 'skill', level: lvl };
  if (sourceRow.startsWith('general-feat')) return { group: 'general', level: lvl };
  if (sourceRow.startsWith('archetype-feat')) return { group: 'archetype', level: lvl };
  if (
    (classSlug && sourceRow.startsWith(`${classSlug}-feat`)) ||
    sourceRow.startsWith('class-feat')
  ) {
    return { group: 'class', level: lvl };
  }
  return { group: null, level: lvl };
}

/** "builder-spell-section--mystic-spellcasting--2" -> {entry: "mystic-spellcasting", rank: 2}. */
function spellSection(sourceRow: string | undefined): {
  entry: string | null;
  rank: number | null;
} {
  const m = sourceRow ? /builder-spell-section--(.+)--(\d+)$/.exec(sourceRow) : null;
  return m ? { entry: m[1], rank: Number(m[2]) } : { entry: null, rank: null };
}

/**
 * Turn a Demiplane character record into a build plan. Pure: no I/O, so it can be
 * tested against saved records.
 */
export function planFromDemiplane(
  record: DemiplaneCharacterRecord,
  source: { url: string; nexus: string; characterId: string }
): Sf2eBuildPlan {
  const engines = record.data.engines;
  const custom = new Map<string, unknown>();
  for (const e of engines) {
    if (e.type === 'CustomDemiplaneEngine') custom.set(e.name, e.value);
  }

  const plan: Sf2eBuildPlan = {
    source,
    name: String(custom.get('character_name') ?? record.name ?? 'Imported Character'),
    level: toNumber(custom.get('character_level')) ?? record.level ?? 1,
    xp: toNumber(custom.get('exp')),
    heroPoints: toNumber(custom.get('character_hero-points')),
    hpCurrent: toNumber(custom.get('character_hit-points_current')),
    focusCurrent: toNumber(custom.get('character_focus_current')),
    credits: toNumber(custom.get('character_currency_credits')),
    upb: toNumber(custom.get('character_currency_upb')),
    ancestry: null,
    heritage: null,
    background: null,
    class: null,
    classFeatureChoices: [],
    classChoices: [],
    boosts: { ancestry: [], background: [], levels: {} },
    skillSteps: {},
    loreSteps: {},
    feats: [],
    spells: [],
    spellSlots: {},
    items: [],
    freeTextItems: (custom.get('character_other-items-freetext') as string) || null,
    portraitUrl:
      typeof record.avatar_url === 'string' && record.avatar_url ? record.avatar_url : null,
    ignored: [],
  };

  // Class first: feat slot names include the class slug.
  for (const e of engines) {
    const k = engineKind(e.name);
    if (k?.kind === 'class') plan.class = k.slug;
  }

  const itemsByEngine = new Map<string, PlannedItem>();
  const featsByEngine = new Map<string, PlannedFeat>();
  // Choices made inside a feat (Assurance's skill), linked to the feat by parentEngine.
  const featPicks: { parent: string; value: string; label: string }[] = [];
  const gradeUpgrades: { parent: string; grade: string }[] = [];

  for (const e of engines) {
    const args = e.args ?? {};
    if (e.type === 'CustomDemiplaneEngine') continue;

    if (e.name === 'core/selection/attribute/boost.eng') {
      const attr = ATTRIBUTES[String(args.slug ?? args.name ?? '').toLowerCase()];
      if (!attr) {
        plan.ignored.push(`${e.name} (${String(args.name)})`);
        continue;
      }
      const row = String(args.sourceRow ?? '');
      const level = /^attribute-boosts-level-(\d+)/.exec(row);
      if (row === 'ancestry-boosts') plan.boosts.ancestry.push(attr);
      else if (row === 'background-boosts') plan.boosts.background.push(attr);
      else if (level) (plan.boosts.levels[level[1]] ??= []).push(attr);
      else plan.ignored.push(`${e.name} (${row})`);
      continue;
    }

    if (e.name === 'core/selection/skill/increase/index.eng') {
      const name = String(args.name ?? '');
      if (/ lore$/i.test(name)) plan.loreSteps[name] = (plan.loreSteps[name] ?? 0) + 1;
      else {
        const slug = String(args.slug ?? name).toLowerCase();
        plan.skillSteps[slug] = (plan.skillSteps[slug] ?? 0) + 1;
        // The class's own skill choice (e.g. envoy: Deception, Diplomacy or Intimidation)
        // also answers the class item's ChoiceSet.
        if (/initial-proficiencies-.*select-skill/.test(String(args.sourceRow ?? ''))) {
          plan.classChoices.push(slug);
        }
      }
      continue;
    }

    if (e.name === 'shared/selection/generic-choice/index.eng') {
      // A choice inside a feat (Predatory: claw or jaws). The slug is "<choiceID>-<value>".
      const slug = String(args.slug ?? '');
      const choiceId = String(args.choiceID ?? '');
      const value =
        choiceId && slug.startsWith(`${choiceId}-`) ? slug.slice(choiceId.length + 1) : slug;
      if (args.parentEngine && value) {
        featPicks.push({ parent: String(args.parentEngine), value, label: String(args.name) });
      } else plan.ignored.push(`${e.name} (${String(args.name)})`);
      continue;
    }

    if (e.name === 'core/selection/skill/custom-selection/index.eng') {
      const value = String(args.skill ?? args.slug ?? '').toLowerCase();
      if (args.parentEngine && value) {
        featPicks.push({ parent: String(args.parentEngine), value, label: String(args.name) });
      } else plan.ignored.push(`${e.name} (${String(args.name)})`);
      continue;
    }

    const k = engineKind(e.name);
    if (!k) {
      if (e.name !== 'core/character.eng') plan.ignored.push(e.name);
      continue;
    }

    switch (k.kind) {
      case 'ancestry':
        plan.ancestry = k.slug;
        break;
      case 'heritage':
        plan.heritage = k.slug;
        break;
      case 'background':
        plan.background = k.slug;
        break;
      case 'class':
        break;
      case 'class-feature':
        plan.classFeatureChoices.push(k.slug);
        break;
      case 'feat': {
        const slot = featSlot(args.sourceRow as string | undefined, plan.class);
        const feat: PlannedFeat = { slug: k.slug, name: String(args.name ?? k.slug), ...slot };
        plan.feats.push(feat);
        if (e.demiplaneEngineId) featsByEngine.set(e.demiplaneEngineId, feat);
        break;
      }
      case 'spell': {
        // Spells picked through a feat (e.g. Cantrip Expansion) have no section: they are
        // cantrips of the class's own spellcasting (entry null = the main entry).
        const section = spellSection(args.sourceRow as string | undefined);
        plan.spells.push({
          slug: k.slug,
          name: String(args.name ?? k.slug),
          rank: section.rank ?? 0,
          entry: section.entry,
        });
        break;
      }
      case 'item': {
        const grade = /^(?:armor|weapon)-improvement-(.+)$/.exec(k.slug);
        if (grade && args.parentEngine) {
          gradeUpgrades.push({ parent: String(args.parentEngine), grade: grade[1] });
          break;
        }
        if (grade) {
          plan.ignored.push(`grade upgrade "${k.slug}" not attached to any item`);
          break;
        }
        const item: PlannedItem = {
          slug: k.slug,
          quantity: 1,
          equipped: false,
          held: null,
          grade: null,
        };
        plan.items.push(item);
        if (e.demiplaneEngineId) itemsByEngine.set(e.demiplaneEngineId, item);
        break;
      }
      default:
        plan.ignored.push(e.name);
    }
  }

  // Sheet state attached to item engines.
  const hands: Record<string, 'primary' | 'offhand' | 'both'> = {
    character_hand_primary_equipped_id: 'primary',
    'character_hand_primary_equipped-id': 'primary',
    'character_hand_offhand_equipped-id': 'offhand',
    'character_hand_both_equipped-id': 'both',
  };
  for (const [name, value] of custom) {
    const equipped = /^([0-9a-f-]{36})-is-equipped$/.exec(name);
    if (equipped) {
      const item = itemsByEngine.get(equipped[1]);
      if (item) item.equipped = toNumber(value) === 1;
      continue;
    }
    if (name in hands && typeof value === 'string') {
      const item = itemsByEngine.get(value);
      if (item) {
        item.held = hands[name] as PlannedItem['held'];
        item.equipped = true;
      }
      continue;
    }
    const slots = /^character_spell-feature_(.+)_spell-slots_rank-(\d+)_current$/.exec(name);
    if (slots) {
      const n = toNumber(value);
      if (n !== null) (plan.spellSlots[slots[1]] ??= {})[slots[2]] = n;
    }
  }
  for (const pick of featPicks) {
    const feat = featsByEngine.get(pick.parent);
    if (feat) (feat.choices ??= []).push(pick.value);
    else plan.ignored.push(`choice "${pick.label}" for an unknown feat`);
  }
  for (const upgrade of gradeUpgrades) {
    const item = itemsByEngine.get(upgrade.parent);
    if (item) item.grade = upgrade.grade;
    else plan.ignored.push(`grade upgrade "${upgrade.grade}" for an unknown item`);
  }

  // Merge identical unequipped stacks (Demiplane lists each copy separately).
  const merged: PlannedItem[] = [];
  for (const item of plan.items) {
    const same = merged.find(
      m => m.slug === item.slug && !m.equipped && !item.equipped && m.grade === item.grade
    );
    if (same) same.quantity += item.quantity;
    else merged.push({ ...item });
  }
  plan.items = merged;

  return plan;
}

/** Hosts Demiplane serves uploaded portraits from. Nothing else is fetched. */
const PORTRAIT_HOSTS = [
  /^demiplane-prod-app-avatar\.s3\.[a-z0-9-]+\.amazonaws\.com$/,
  /(^|\.)demiplane\.com$/,
];
/**
 * Image type from the file's first bytes. Demiplane's image host labels uploads as
 * application/octet-stream, so the Content-Type header cannot be trusted either way.
 */
export function sniffImageType(bytes: Uint8Array): string | null {
  const starts = (...sig: number[]) => sig.every((b, i) => bytes[i] === b);
  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png';
  if (starts(0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (starts(0x47, 0x49, 0x46, 0x38)) return 'image/gif';
  if (
    starts(0x52, 0x49, 0x46, 0x46) &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp';
  }
  return null;
}
export const MAX_PORTRAIT_BYTES = 8 * 1024 * 1024;

/** Download a character portrait from Demiplane as base64, with type and size checks. */
export async function fetchDemiplanePortrait(
  url: string,
  fetchImpl: typeof fetch = fetch
): Promise<{ data: string; mimeType: string }> {
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:' || !PORTRAIT_HOSTS.some(h => h.test(parsed.hostname))) {
    throw new Error(`Portrait link is not on a Demiplane image host: ${parsed.hostname}`);
  }
  const response = await fetchImpl(parsed.toString(), { redirect: 'error' });
  if (!response.ok) throw new Error(`Portrait download failed: HTTP ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length > MAX_PORTRAIT_BYTES) {
    throw new Error(`Portrait is larger than ${MAX_PORTRAIT_BYTES / 1024 / 1024} MB`);
  }
  const mimeType = sniffImageType(bytes);
  if (!mimeType) {
    throw new Error('Portrait is not a PNG, JPEG, GIF or WebP image');
  }
  return { data: bytes.toString('base64'), mimeType };
}
