import { z } from 'zod';
import { FoundryClient } from '../../foundry-client.js';
import { Logger } from '../../logger.js';
import {
  fetchDemiplaneCharacter,
  fetchDemiplanePortrait,
  planFromDemiplane,
} from '../../systems/sf2e/demiplane.js';

export interface Sf2eImportDemiplaneToolsOptions {
  foundryClient: FoundryClient;
  logger: Logger;
  /** Injected in tests. */
  fetchImpl?: typeof fetch;
}

const importSchema = z
  .object({
    url: z.string().min(1),
    actor: z.string().min(1).optional(),
    replace: z.boolean().default(false),
    dry_run: z.boolean().default(false),
    folder: z.string().min(1).optional(),
    import_portrait: z.boolean().optional(),
    tokenize: z.boolean().optional(),
  })
  .strict()
  // Pictures are the GM's call on every import and update: never assume.
  .refine(a => a.dry_run || a.import_portrait !== undefined, {
    message:
      'import_portrait is required: ask the GM whether to use the Demiplane portrait for this character',
    path: ['import_portrait'],
  })
  .refine(a => a.dry_run || !a.import_portrait || a.tokenize !== undefined, {
    message:
      'tokenize is required with import_portrait: ask the GM whether to make a round token from it',
    path: ['tokenize'],
  });

/**
 * Starfinder 2e: import a character from a shared Demiplane character sheet.
 *
 * The server reads the sheet (one anonymous GET; shared sheets are public) and turns the
 * builder choices into a build plan; the Foundry module builds the actor from the plan
 * with the sf2e system's own items and rules, so all numbers are computed by Foundry.
 */
export class Sf2eImportDemiplaneTools {
  private foundryClient: FoundryClient;
  private logger: Logger;
  private fetchImpl: typeof fetch | undefined;

  constructor({ foundryClient, logger, fetchImpl }: Sf2eImportDemiplaneToolsOptions) {
    this.foundryClient = foundryClient;
    this.logger = logger.child({ component: 'Sf2eImportDemiplaneTools' });
    this.fetchImpl = fetchImpl;
  }

  getToolDefinitions() {
    return [
      {
        name: 'sf2e-import-demiplane-character',
        description:
          '[Starfinder 2e only] Import a player character from a shared Demiplane character-sheet ' +
          'link (https://app.demiplane.com/nexus/starfinder2e/character-sheet/<id>). Reads the ' +
          "sheet's choices (ancestry, heritage, background, class and class choices, attribute " +
          'boosts, skill training, feats, spells, equipment, credits, XP, current HP) and builds ' +
          'the actor from the sf2e compendiums, answering the class/ancestry choice prompts ' +
          'automatically. Fills an existing empty character (actor = exact name or id), or ' +
          'creates a new one. Returns what was matched, what was not, choices that need doing ' +
          "by hand, and the actor's computed AC, HP, saves, Perception, skills and spell DC " +
          'so they can be compared with the sheet. Use dry_run first to see the match report ' +
          'without changing anything. Before a real import or update, ALWAYS ask the GM two ' +
          'questions and pass the answers: import the Demiplane portrait (import_portrait)? and ' +
          'if so, make a round token from it (tokenize)? A GM may want their own pictures, so ' +
          'never assume either answer, also not on later updates. Unofficial: relies on the ' +
          'format of Demiplane pages.',
        inputSchema: {
          type: 'object',
          properties: {
            url: {
              type: 'string',
              description: 'Shared Demiplane Starfinder 2e character-sheet link',
            },
            actor: {
              type: 'string',
              description:
                'Existing character actor to fill (exact name or id). It is renamed to the ' +
                'character name. Omit to create a new actor.',
            },
            replace: {
              type: 'boolean',
              description:
                'Delete all items of the existing actor and rebuild it. Needed when the actor ' +
                'already has an ancestry, background or class. Default false.',
              default: false,
            },
            dry_run: {
              type: 'boolean',
              description: 'Only report matches and open choices; change nothing. Default false.',
              default: false,
            },
            folder: {
              type: 'string',
              description: 'Folder for a newly created actor',
            },
            import_portrait: {
              type: 'boolean',
              description:
                "Use the sheet's portrait as the actor image (saved as WebP in the world). " +
                'Required unless dry_run: ask the GM. false keeps the current images.',
            },
            tokenize: {
              type: 'boolean',
              description:
                'With import_portrait: also make a round, frameless token image (transparent ' +
                'outside the circle) and use it for the token; false uses the portrait as is. ' +
                'Required with import_portrait: ask the GM.',
            },
          },
          required: ['url'],
        },
      },
    ];
  }

  async handleImportDemiplaneCharacter(args: any): Promise<any> {
    const { url, actor, replace, dry_run, folder, import_portrait, tokenize } =
      importSchema.parse(args);
    this.logger.info('Importing Demiplane character', { url, actor, dry_run });

    const fetched = await fetchDemiplaneCharacter(url, this.fetchImpl);
    const plan = planFromDemiplane(fetched.record, fetched);
    if (fetched.nexus !== 'starfinder2e') {
      throw new Error(`Only Starfinder 2e sheets are supported (this link is ${fetched.nexus})`);
    }

    let portrait: { data: string; mimeType: string; tokenize: boolean } | undefined;
    if (!dry_run && import_portrait) {
      if (!plan.portraitUrl) throw new Error('The Demiplane sheet has no portrait to import');
      portrait = {
        ...(await fetchDemiplanePortrait(plan.portraitUrl, this.fetchImpl)),
        tokenize: tokenize === true,
      };
    }

    const report = await this.foundryClient.query('foundry-mcp-bridge.sf2e-build-character', {
      plan,
      source: 'demiplane',
      ...(portrait ? { portrait } : {}),
      ...(actor ? { actorIdentifier: actor } : {}),
      replace,
      dryRun: dry_run,
      ...(folder ? { folder } : {}),
    });
    if (report?.error) throw new Error(String(report.error));

    return {
      source: plan.source.url,
      character: {
        name: plan.name,
        level: plan.level,
        class: plan.class,
        ancestry: plan.ancestry,
        hasPortrait: plan.portraitUrl !== null,
      },
      ...report,
      // Things the sheet holds that cannot be matched to compendium items.
      ...(plan.freeTextItems ? { freeTextItems: plan.freeTextItems } : {}),
      ...(plan.ignored.length > 0 ? { ignoredSheetEntries: plan.ignored } : {}),
    };
  }
}
