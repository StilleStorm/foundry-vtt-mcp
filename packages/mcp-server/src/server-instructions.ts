/**
 * Instructions sent to MCP clients when they connect (the `instructions` field of the
 * initialize result). Clients add them to the model's context, so rules that must hold
 * for every caller, whichever AI or client it is, belong here as well as in the tool
 * descriptions.
 */
export const SERVER_INSTRUCTIONS = [
  'Foundry VTT bridge. The person you are working with is the GM of the Foundry world.',
  '',
  'Character imports and updates (e.g. sf2e-import-demiplane-character): before every real run, ' +
    'including every later update of an already imported character, ask the GM two separate ' +
    'questions and pass the answers: import the character portrait (import_portrait)? and, if ' +
    'yes, make a round, frameless token from it (tokenize)? Never assume either answer and never ' +
    'reuse an answer from an earlier run: a GM may keep their own pictures on any round. A ' +
    'dry_run needs no answers.',
].join('\n');
