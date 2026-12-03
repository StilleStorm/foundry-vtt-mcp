/**
 * Save a character portrait into the world, and optionally a round token made from it.
 *
 * Runs in the GM's browser: the image arrives as base64 (fetched by the MCP server, so no
 * cross-origin canvas taint), is drawn on a canvas and saved as WebP through Foundry's
 * FilePicker. The token is a square crop clipped to a circle with a transparent outside and
 * no frame. File names carry a short content hash, so re-importing the same picture reuses
 * the file and a new picture never shows a stale cached one.
 */

export interface PortraitInput {
  /** Base64-encoded image bytes. */
  data: string;
  mimeType: string;
  tokenize: boolean;
}

export interface SavedPortrait {
  portrait: string;
  token: string | null;
}

const MAX_PORTRAIT_SIDE = 1024;
const TOKEN_SIZE = 512;

/**
 * Square crop for a token: full width or height, centred horizontally and placed a little
 * above centre vertically, where faces usually are in portrait-format pictures.
 */
export function squareCrop(
  width: number,
  height: number
): { sx: number; sy: number; side: number } {
  const side = Math.min(width, height);
  return {
    sx: Math.round((width - side) / 2),
    sy: Math.round((height - side) * 0.2),
    side,
  };
}

/** Scale (w, h) down so the longer side is at most `max`. */
export function fitWithin(
  width: number,
  height: number,
  max: number
): { width: number; height: number } {
  const scale = Math.min(1, max / Math.max(width, height));
  return { width: Math.round(width * scale), height: Math.round(height * scale) };
}

function base64ToBytes(data: string): Uint8Array<ArrayBuffer> {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function shortHash(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-1', bytes);
  return Array.from(new Uint8Array(digest).slice(0, 4))
    .map(b => b.toString(16).padStart(2, '0'))
    .join('');
}

function canvasToWebp(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      blob => (blob ? resolve(blob) : reject(new Error('Could not encode the image as WebP'))),
      'image/webp',
      quality
    );
  });
}

async function upload(directory: string, name: string, blob: Blob): Promise<string> {
  const FilePickerAPI =
    (globalThis as any).foundry?.applications?.apps?.FilePicker?.implementation ??
    (globalThis as any).FilePicker;
  try {
    await FilePickerAPI.createDirectory('data', directory, { bucket: null });
  } catch {
    // Already exists.
  }
  const file = new File([blob], name, { type: 'image/webp' });
  const response = await FilePickerAPI.upload('data', directory, file, {}, { notify: false });
  if (!response?.path) throw new Error(`Uploading ${name} failed`);
  return response.path as string;
}

export async function savePortrait(input: PortraitInput, baseName: string): Promise<SavedPortrait> {
  const bytes = base64ToBytes(input.data);
  const bitmap = await createImageBitmap(new Blob([bytes], { type: input.mimeType }));
  const directory = `worlds/${(game as any).world.id}/portraits`;
  const stem = `${baseName || 'character'}-${await shortHash(bytes)}`;

  const size = fitWithin(bitmap.width, bitmap.height, MAX_PORTRAIT_SIDE);
  const canvas = document.createElement('canvas');
  canvas.width = size.width;
  canvas.height = size.height;
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, size.width, size.height);
  const portrait = await upload(directory, `${stem}.webp`, await canvasToWebp(canvas, 0.88));

  let token: string | null = null;
  if (input.tokenize) {
    const crop = squareCrop(bitmap.width, bitmap.height);
    const side = Math.min(crop.side, TOKEN_SIZE);
    const round = document.createElement('canvas');
    round.width = side;
    round.height = side;
    const ctx = round.getContext('2d')!;
    ctx.beginPath();
    ctx.arc(side / 2, side / 2, side / 2, 0, Math.PI * 2);
    ctx.closePath();
    ctx.clip();
    ctx.drawImage(bitmap, crop.sx, crop.sy, crop.side, crop.side, 0, 0, side, side);
    token = await upload(directory, `${stem}-token.webp`, await canvasToWebp(round, 0.9));
  }
  bitmap.close();
  return { portrait, token };
}
