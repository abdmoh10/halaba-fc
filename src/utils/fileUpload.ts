/**
 * Secure client-side image upload validation & sanitization helper.
 * Verifies file size, extension, MIME type, and actual binary magic bytes,
 * then re-encodes raster images through HTML Canvas to strip embedded metadata/payloads.
 */

export const ACCEPT_RASTER_IMAGES =
  '.png,.jpg,.jpeg,.webp,.gif,image/png,image/jpeg,image/webp,image/gif';

const ALLOWED_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif']);
const ALLOWED_MIME_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'image/gif',
]);

export type DetectedImageFormat = 'png' | 'jpeg' | 'gif' | 'webp';

/**
 * Inspects binary file header magic bytes to confirm actual raster image content.
 * Rejects SVG, HTML, scripts, executables, and disguised non-image files.
 */
export function detectImageMagicType(bytes: Uint8Array): DetectedImageFormat | null {
  if (!bytes || bytes.length < 12) return null;

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'png';
  }

  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'jpeg';
  }

  // GIF: "GIF87a" or "GIF89a"
  if (
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    return 'gif';
  }

  // WEBP: "RIFF" .... "WEBP"
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'webp';
  }

  return null;
}

export interface ImageUploadOptions {
  maxBytes?: number;
  maxDim?: number;
  quality?: number;
}

/**
 * Validates and re-encodes an uploaded image file via Canvas.
 * Never resolves to unvalidated FileReader data on malformed or non-raster files.
 */
export async function validateAndProcessImageFile(
  file: File,
  options: ImageUploadOptions = {}
): Promise<string> {
  const maxBytes = options.maxBytes ?? 10 * 1024 * 1024;
  const maxDim = options.maxDim ?? 1200;
  const quality = options.quality ?? 0.88;

  if (!file || file.size <= 0) {
    throw new Error('Selected file is empty.');
  }

  if (file.size > maxBytes) {
    const maxMb = Math.max(1, Math.round(maxBytes / (1024 * 1024)));
    throw new Error(`File size exceeds ${maxMb}MB limit. Please select a smaller image.`);
  }

  const fileName = (file.name || '').trim().toLowerCase();
  const extMatch = fileName.match(/\.([a-z0-9]+)$/);
  if (extMatch && !ALLOWED_EXTENSIONS.has(extMatch[1])) {
    throw new Error('Unsupported file extension. Only PNG, JPG, WEBP, and GIF images are allowed.');
  }

  const normalizedMime = (file.type || '').trim().toLowerCase();
  if (normalizedMime && !ALLOWED_MIME_TYPES.has(normalizedMime)) {
    throw new Error('Unsupported file type. Only PNG, JPG, WEBP, and GIF images are allowed.');
  }

  const headerBuffer = await file.slice(0, 16).arrayBuffer();
  const detectedFormat = detectImageMagicType(new Uint8Array(headerBuffer));
  if (!detectedFormat) {
    throw new Error('Invalid image file content. Please upload a valid PNG, JPG, WEBP, or GIF image.');
  }

  const rawDataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string' && reader.result.startsWith('data:')) {
        resolve(reader.result);
      } else {
        reject(new Error('Failed to read image file.'));
      }
    };
    reader.onerror = () => reject(new Error('Failed to read image file.'));
    reader.readAsDataURL(file);
  });

  return new Promise<string>((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      let width = img.naturalWidth || img.width;
      let height = img.naturalHeight || img.height;

      if (!width || !height || width <= 0 || height <= 0) {
        reject(new Error('Invalid image dimensions.'));
        return;
      }

      if (width > maxDim || height > maxDim) {
        if (width > height) {
          height = Math.max(1, Math.round((height * maxDim) / width));
          width = maxDim;
        } else {
          width = Math.max(1, Math.round((width * maxDim) / height));
          height = maxDim;
        }
      }

      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        reject(new Error('Image processing is not supported in this browser.'));
        return;
      }

      ctx.drawImage(img, 0, 0, width, height);
      const outputMime = detectedFormat === 'png' ? 'image/png' : 'image/jpeg';
      const encoded =
        outputMime === 'image/png'
          ? canvas.toDataURL('image/png')
          : canvas.toDataURL('image/jpeg', quality);

      if (!encoded.startsWith('data:image/')) {
        reject(new Error('Failed to process uploaded image.'));
        return;
      }

      resolve(encoded);
    };
    img.onerror = () => reject(new Error('Unable to decode image file. Please select another image.'));
    img.src = rawDataUrl;
  });
}
