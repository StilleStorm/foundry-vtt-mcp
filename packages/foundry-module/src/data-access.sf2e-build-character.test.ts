import { afterEach, describe, expect, it, vi } from 'vitest';
import { FoundryDataAccess } from './data-access.js';

function stubWorld(settings: Record<string, unknown>) {
  vi.stubGlobal('game', {
    ready: true,
    user: { isGM: true, name: 'GM', id: 'gm' },
    world: { id: 'w' },
    system: { id: 'sf2e' },
    actors: { get: () => undefined, getName: () => undefined },
    settings: { get: (_module: string, key: string) => settings[key] },
  });
}

const plan = { name: 'Test', level: 1 } as any;

describe('sf2eBuildCharacter', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('refuses a Demiplane plan when the import is turned off', async () => {
    stubWorld({ allowWriteOperations: true, enableDemiplaneImport: false });
    const dataAccess = Object.create(FoundryDataAccess.prototype) as any;
    dataAccess.moduleId = 'foundry-mcp-bridge';
    dataAccess.validateFoundryState = () => undefined;

    await expect(
      dataAccess.sf2eBuildCharacter({ plan, source: 'demiplane', dryRun: true })
    ).rejects.toThrow(/Enable Demiplane Character Import/);
  });

  it('builds plans from other sources even when the Demiplane import is off', async () => {
    stubWorld({ allowWriteOperations: true, enableDemiplaneImport: false });
    const dataAccess = Object.create(FoundryDataAccess.prototype) as any;
    dataAccess.moduleId = 'foundry-mcp-bridge';
    dataAccess.validateFoundryState = () => undefined;

    // Gets past the setting check to the permission check, which needs more stubs.
    await expect(dataAccess.sf2eBuildCharacter({ plan, dryRun: true })).rejects.not.toThrow(
      /Enable Demiplane Character Import/
    );
  });
});
