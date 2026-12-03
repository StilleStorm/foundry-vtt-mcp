import { describe, expect, it, vi } from 'vitest';
import { ActorImageTools } from './actor-image.js';

function makeTools() {
  const query = vi.fn().mockResolvedValue({ success: true });
  const logger: any = { child: () => logger, info: vi.fn(), error: vi.fn() };
  const tools = new ActorImageTools({ foundryClient: { query } as any, logger });
  return { tools, query };
}

describe('set-actor-image', () => {
  it('requires actor, image and an explicit tokenize choice', () => {
    const [def] = makeTools().tools.getToolDefinitions();
    expect(def.inputSchema.required).toEqual(['actor', 'image', 'tokenize']);
  });

  it('forwards the request with defaults', async () => {
    const { tools, query } = makeTools();
    await tools.handleSetActorImage({
      actor: 'Boggard',
      image: 'assets/npcs/b.webp',
      tokenize: true,
    });
    expect(query).toHaveBeenCalledWith('foundry-mcp-bridge.set-actor-image', {
      actor: 'Boggard',
      image: 'assets/npcs/b.webp',
      tokenize: true,
      update_scene_tokens: true,
    });
  });

  it('refuses URLs, absolute paths and parent folders', async () => {
    const { tools, query } = makeTools();
    for (const image of ['https://example.com/a.png', '/etc/a.png', 'assets/../../a.png']) {
      await expect(
        tools.handleSetActorImage({ actor: 'A', image, tokenize: false })
      ).rejects.toThrow(/Data folder/);
    }
    await expect(tools.handleSetActorImage({ actor: 'A', image: 'a.png' })).rejects.toThrow();
    expect(query).not.toHaveBeenCalled();
  });
});
