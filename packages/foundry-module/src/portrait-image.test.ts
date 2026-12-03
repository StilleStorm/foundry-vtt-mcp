import { describe, expect, it } from 'vitest';
import { fitWithin, squareCrop } from './portrait-image.js';

describe('squareCrop', () => {
  it('uses the whole of a square image', () => {
    expect(squareCrop(500, 500)).toEqual({ sx: 0, sy: 0, side: 500 });
  });

  it('centres a landscape crop horizontally', () => {
    expect(squareCrop(800, 400)).toEqual({ sx: 200, sy: 0, side: 400 });
  });

  it('keeps a portrait crop near the top, where the face usually is', () => {
    expect(squareCrop(400, 900)).toEqual({ sx: 0, sy: 100, side: 400 });
  });
});

describe('fitWithin', () => {
  it('shrinks only images larger than the limit', () => {
    expect(fitWithin(2048, 1024, 1024)).toEqual({ width: 1024, height: 512 });
    expect(fitWithin(500, 500, 1024)).toEqual({ width: 500, height: 500 });
  });
});
