import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { Sf2eImportDemiplaneTools } from './import-demiplane.js';

const record = JSON.parse(
  readFileSync(
    new URL('../../systems/sf2e/fixtures/demiplane-sf2e-mystic.json', import.meta.url),
    'utf8'
  )
);
const url = `https://app.demiplane.com/nexus/starfinder2e/character-sheet/${record.uuid}`;
const page = `<script>self.__next_f.push([1,${JSON.stringify(`1:${JSON.stringify(record)}`)}])</script>`;

const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function setup(queryResult: unknown = { actor: { id: 'a1', name: "Va'Zha" }, unresolved: [] }) {
  const query = vi.fn(async () => queryResult);
  const logger: any = { child: () => logger, info: vi.fn(), debug: vi.fn(), error: vi.fn() };
  const fetchImpl = vi.fn(async (target: string) =>
    target.endsWith('.png')
      ? new Response(png, { status: 200, headers: { 'content-type': 'application/octet-stream' } })
      : new Response(page, { status: 200 })
  );
  const tools = new Sf2eImportDemiplaneTools({
    foundryClient: { query } as any,
    logger,
    fetchImpl: fetchImpl as any,
  });
  return { tools, query, fetchImpl };
}

describe('sf2e-import-demiplane-character', () => {
  it('sends the build plan to Foundry and passes the report back', async () => {
    const { tools, query } = setup();
    const result = await tools.handleImportDemiplaneCharacter({
      url,
      actor: 'Player One',
      dry_run: true,
    });

    const [name, payload] = query.mock.calls[0] as unknown as [string, any];
    expect(name).toBe('foundry-mcp-bridge.sf2e-build-character');
    expect(payload).toMatchObject({
      actorIdentifier: 'Player One',
      dryRun: true,
      replace: false,
      source: 'demiplane',
    });
    expect(payload.plan).toMatchObject({ name: "Va'Zha", class: 'mystic', level: 5 });
    expect(result).toMatchObject({
      character: { name: "Va'Zha", level: 5, class: 'mystic', ancestry: 'shirren' },
      actor: { id: 'a1' },
    });
    expect(result).not.toHaveProperty('freeTextItems');
  });

  it('rejects unknown arguments and non-Demiplane links before any request', async () => {
    const { tools, fetchImpl } = setup();
    await expect(tools.handleImportDemiplaneCharacter({ url, bogus: 1 })).rejects.toThrow();
    await expect(
      tools.handleImportDemiplaneCharacter({ url: 'https://example.com/x' })
    ).rejects.toThrow(/Demiplane/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('surfaces a Foundry-side refusal', async () => {
    const { tools } = setup({ error: 'Access denied', success: false });
    await expect(
      tools.handleImportDemiplaneCharacter({ url, import_portrait: false })
    ).rejects.toThrow(/Access denied/);
  });

  it('requires the GM to answer the portrait questions on a real import', async () => {
    const { tools, fetchImpl } = setup();
    await expect(tools.handleImportDemiplaneCharacter({ url })).rejects.toThrow(/import_portrait/);
    await expect(
      tools.handleImportDemiplaneCharacter({ url, import_portrait: true })
    ).rejects.toThrow(/tokenize/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('downloads the portrait and passes it on with the tokenize answer', async () => {
    const { tools, query, fetchImpl } = setup();
    await tools.handleImportDemiplaneCharacter({ url, import_portrait: true, tokenize: true });
    expect(fetchImpl).toHaveBeenCalledWith(record.avatar_url, { redirect: 'error' });
    const [, payload] = query.mock.calls[0] as unknown as [string, any];
    expect(payload.portrait).toEqual({
      data: png.toString('base64'),
      mimeType: 'image/png',
      tokenize: true,
    });
  });

  it('sends no picture when the GM declines', async () => {
    const { tools, query, fetchImpl } = setup();
    await tools.handleImportDemiplaneCharacter({ url, import_portrait: false });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [, payload] = query.mock.calls[0] as unknown as [string, any];
    expect(payload.portrait).toBeUndefined();
  });
});
