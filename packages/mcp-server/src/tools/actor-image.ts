import { z } from 'zod';
import { FoundryClient } from '../foundry-client.js';
import { Logger } from '../logger.js';

const setActorImageSchema = z
  .object({
    actor: z.string().min(1),
    image: z
      .string()
      .min(1)
      .refine(p => !/^[a-z][a-z0-9+.-]*:/i.test(p) && !p.startsWith('/') && !p.includes('..'), {
        message:
          'image must be a path inside the Foundry Data folder, e.g. "assets/npcs/frog.webp"',
      }),
    tokenize: z.boolean(),
    update_scene_tokens: z.boolean().default(true),
  })
  .strict();

/**
 * Set an actor's picture from an image already in the Foundry Data folder, optionally
 * with a round, frameless token made from it.
 */
export class ActorImageTools {
  private foundryClient: FoundryClient;
  private logger: Logger;

  constructor({ foundryClient, logger }: { foundryClient: FoundryClient; logger: Logger }) {
    this.foundryClient = foundryClient;
    this.logger = logger.child({ component: 'ActorImageTools' });
  }

  getToolDefinitions() {
    return [
      {
        name: 'set-actor-image',
        description:
          "Set an actor's picture (portrait) and token image from an image in the Foundry Data " +
          'folder. The picture is saved as WebP in the world (at most 1024 px); with tokenize it ' +
          'also makes a round, frameless token image (transparent outside the circle) and turns ' +
          "the system's token ring off. Tokens of the actor already placed on the current scene " +
          "are updated too unless update_scene_tokens is false. Pictures are the GM's call: " +
          'ask the GM whether to make a round token rather than assuming.',
        inputSchema: {
          type: 'object',
          properties: {
            actor: { type: 'string', description: 'Actor name or ID' },
            image: {
              type: 'string',
              description:
                'Image path relative to the Foundry Data folder, e.g. "assets/npcs/frog.png"',
            },
            tokenize: {
              type: 'boolean',
              description:
                'Also make a round, frameless token from the picture (false: the token uses the picture as it is)',
            },
            update_scene_tokens: {
              type: 'boolean',
              description:
                "Also change the actor's tokens already on the current scene (default: true)",
              default: true,
            },
          },
          required: ['actor', 'image', 'tokenize'],
        },
      },
    ];
  }

  async handleSetActorImage(args: any): Promise<any> {
    const parsed = setActorImageSchema.parse(args);
    this.logger.info('Setting actor image', { actor: parsed.actor, image: parsed.image });
    try {
      return await this.foundryClient.query('foundry-mcp-bridge.set-actor-image', parsed);
    } catch (error) {
      this.logger.error('Failed to set actor image', error);
      throw new Error(
        `Failed to set actor image: ${error instanceof Error ? error.message : 'Unknown error'}`
      );
    }
  }
}
