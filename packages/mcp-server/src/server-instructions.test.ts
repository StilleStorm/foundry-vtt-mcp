import { describe, expect, it } from 'vitest';
import { SERVER_INSTRUCTIONS } from './server-instructions.js';

describe('SERVER_INSTRUCTIONS', () => {
  it('tells every client to ask the GM both picture questions on each import', () => {
    expect(SERVER_INSTRUCTIONS).toMatch(/import_portrait/);
    expect(SERVER_INSTRUCTIONS).toMatch(/tokenize/);
    expect(SERVER_INSTRUCTIONS).toMatch(/every later update/);
  });
});
