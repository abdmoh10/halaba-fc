/**
 * URL and media source sanitization helpers to prevent unsafe navigation schemes
 * (such as javascript:, data:text/html, or vbscript:) and open-redirect vectors.
 */

const SAFE_DATA_IMAGE_REGEX = /^data:image\/(?:png|jpe?g|webp|gif);base64,[a-z0-9+/=\s]+$/i;
const CONTROL_CHAR_REGEX = /[\u0000-\u001F\u007F]/;

export function getSafeExternalUrl(raw?: string | null): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || CONTROL_CHAR_REGEX.test(trimmed)) return null;

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

export function getSafeImageUrl(raw?: string | null): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || CONTROL_CHAR_REGEX.test(trimmed)) return null;

  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    return trimmed;
  }

  if (trimmed.toLowerCase().startsWith('data:')) {
    return SAFE_DATA_IMAGE_REGEX.test(trimmed) ? trimmed : null;
  }

  return getSafeExternalUrl(trimmed);
}

export function getSafeCheckoutRedirectUrl(raw?: string | null): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || CONTROL_CHAR_REGEX.test(trimmed)) return null;

  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    return trimmed;
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return null;
    const host = parsed.hostname.toLowerCase();
    if (host === 'chapa.co' || host.endsWith('.chapa.co')) {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}
