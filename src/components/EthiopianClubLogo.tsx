import React, { useState, useEffect } from 'react';
import halabaLogoUrl from '../assets/images/halaba-crest-260.webp';
import { HalabaCrest } from './HalabaCrest';
import { resolveApiUrl } from '../utils/api';
import { getSafeImageUrl } from '../utils/url';

// Official Ethiopian Premier League club crest mappings served via same-origin club-badge proxy
export const OFFICIAL_CLUB_BADGES: Record<string, string> = {
  halaba: halabaLogoUrl,
  cbe_sa: '/api/club-badge?b=fn7am21727368578.png',
  insurance: '/api/club-badge?b=oboroa1776295149.png',
  medhin: '/api/club-badge?b=oboroa1776295149.png',
  fasil: '/api/club-badge?b=xivgrb1790265423.png',
  adama: '/api/club-badge?b=4yijrk1615830040.png',
  electric: '/api/club-badge?b=nywmq91790265280.png',
  bunna: '/api/club-badge?b=welkj51790265316.png',
  bahirdar: '/api/club-badge?b=o25wvi1790265058.png',
  saintgeorge: '/api/club-badge?b=r5orqa1615830067.png',
  giorgis: '/api/club-badge?b=r5orqa1615830067.png',
  defence: '/api/club-badge?b=o1ig4m1760893133.png',
  mekelakeya: '/api/club-badge?b=o1ig4m1760893133.png',
  welwalo: '/api/club-badge?b=x1aihm1727368029.png',
  wolaitta: '/api/club-badge?b=zveh4e1615830076.png',
  dicha: '/api/club-badge?b=zveh4e1615830076.png',
  hosaena: '/api/club-badge?b=9f0ozj1790265391.png',
  hossana: '/api/club-badge?b=9f0ozj1790265391.png',
  diredawa: '/api/club-badge?b=70017i1615830053.png',
  gamochencha: '/api/club-badge?b=o3yz391790265452.png',
  sidama: '/api/club-badge?b=45f96b1790265577.png',
  hawassa: '/api/club-badge?b=hawassa_city_sc.png',
  shaggar: '/api/club-badge?b=shaggar_city_epl.png',
  negelle: '/api/club-badge?b=negele_arsi_fc.png',
};

// Canonical English search names for server-side club badge lookup
const CANONICAL_SEARCH_NAMES: Record<string, string> = {
  halaba: 'Halaba Ketema',
  fasil: 'Fasil Kenema',
  wolaitta: 'Wolaitta Dicha',
  dicha: 'Wolaitta Dicha',
  bahirdar: 'Bahir Dar Kenema',
  cbe_sa: 'Commercial Bank of Ethiopia',
  insurance: 'Ethiopian Medhin',
  medhin: 'Ethiopian Medhin',
  adama: 'Adama Kenema',
  electric: 'Ethio Electric',
  bunna: 'Ethiopian Coffee',
  saintgeorge: 'Kidus Giorgis',
  giorgis: 'Kidus Giorgis',
  defence: 'Mechal',
  mekelakeya: 'Mechal',
  welwalo: 'Welwalo Adigrat University',
  hosaena: 'Hadiya Hossana',
  hossana: 'Hadiya Hossana',
  diredawa: 'Dire Dawa Kenema',
  gamochencha: 'Gamo Chencha',
  sidama: 'Sidama Bunna',
  hawassa: 'Hawassa Kenema',
  shaggar: 'Shaggar City',
  negelle: 'Negelle Arsi',
};

const STORAGE_KEY = 'halaba_club_badges_v3';

function normalizeBadgeSrc(raw?: string | null): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // Convert any legacy upstream badge paths stored in caches/DB to local proxy
  const marker = '/images/media/team/badge/';
  const idx = trimmed.indexOf(marker);
  if (idx !== -1) {
    const fileName = trimmed
      .slice(idx + marker.length)
      .split('?')[0]
      .replace(/\/tiny$/i, '');
    if (/^[A-Za-z0-9_-]{1,120}\.(?:png|jpe?g|webp)$/i.test(fileName)) {
      return resolveApiUrl(`/api/club-badge?b=${encodeURIComponent(fileName)}`);
    }
  }

  if (trimmed.startsWith('/api/')) {
    return resolveApiUrl(trimmed);
  }
  return getSafeImageUrl(trimmed);
}

function loadPersistedBadges(): Map<string, string | null> {
  const map = new Map<string, string | null>();
  Object.entries(OFFICIAL_CLUB_BADGES).forEach(([k, v]) => {
    map.set(k.toLowerCase().trim(), normalizeBadgeSrc(v));
  });

  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        Object.entries(parsed).forEach(([k, v]) => {
          if (typeof v === 'string') {
            map.set(k.toLowerCase().trim(), normalizeBadgeSrc(v));
          } else if (v === null) {
            map.set(k.toLowerCase().trim(), null);
          }
        });
      }
    }
  } catch {
    // Ignore localStorage read errors in private browsing/restricted webviews
  }
  return map;
}

function persistBadge(key: string, badge: string | null) {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const raw = localStorage.getItem(STORAGE_KEY);
      const parsed = raw ? JSON.parse(raw) : {};
      parsed[key] = badge;
      localStorage.setItem(STORAGE_KEY, JSON.stringify(parsed));
    }
  } catch {
    // Ignore quota or privacy mode errors
  }
}

const badgeCache = loadPersistedBadges();

export interface EthiopianClubLogoProps {
  teamId?: string;
  teamName: string;
  size?: number;
  badgeUrl?: string;
  priority?: boolean;
  className?: string;
}

export const EthiopianClubLogo: React.FC<EthiopianClubLogoProps> = ({
  teamId = '',
  teamName,
  size = 36,
  badgeUrl,
  priority = false,
  className = '',
}) => {
  const normalizedKey = (teamId || teamName).toLowerCase().trim();
  const isHalaba = normalizedKey.includes('halaba') || teamId === 'halaba';

  const initialBadge = (): string | null => {
    if (isHalaba) return null;
    if (badgeUrl) return normalizeBadgeSrc(badgeUrl);
    if (badgeCache.has(normalizedKey)) {
      return badgeCache.get(normalizedKey) || null;
    }
    if (OFFICIAL_CLUB_BADGES[normalizedKey]) {
      return normalizeBadgeSrc(OFFICIAL_CLUB_BADGES[normalizedKey]);
    }
    for (const [key, val] of Object.entries(OFFICIAL_CLUB_BADGES)) {
      if (normalizedKey.includes(key)) {
        return normalizeBadgeSrc(val);
      }
    }
    return null;
  };

  const [badge, setBadge] = useState<string | null>(initialBadge);
  const [imgError, setImgError] = useState(false);
  const [isLoaded, setIsLoaded] = useState(false);

  useEffect(() => {
    if (isHalaba) {
      return;
    }

    if (badgeUrl) {
      setBadge(normalizeBadgeSrc(badgeUrl));
      setImgError(false);
      return;
    }

    const cached = badgeCache.get(normalizedKey);
    if (cached !== undefined) {
      setBadge(cached);
      return;
    }

    for (const [key, val] of Object.entries(OFFICIAL_CLUB_BADGES)) {
      if (normalizedKey.includes(key)) {
        const normalizedVal = normalizeBadgeSrc(val);
        badgeCache.set(normalizedKey, normalizedVal);
        setBadge(normalizedVal);
        return;
      }
    }

    // Server-side club badge lookup via same-origin proxy
    let isMounted = true;

    const fetchBadge = async () => {
      try {
        const isNumericId = /^\d+$/.test(teamId);
        let lookupPath: string;

        if (isNumericId) {
          lookupPath = `/api/club-badge?id=${encodeURIComponent(teamId)}`;
        } else {
          const canonicalEnglish =
            CANONICAL_SEARCH_NAMES[normalizedKey] ||
            teamName
              .replace(/\(.*?\)/g, '')
              .replace(/\[.*?\]/g, '')
              .replace(/[^\x00-\x7F]/g, '')
              .trim();

          const searchTerm = canonicalEnglish || teamId || teamName;
          lookupPath = `/api/club-badge?team=${encodeURIComponent(searchTerm)}`;
        }

        const response = await fetch(resolveApiUrl(lookupPath));
        if (!response.ok) {
          throw new Error(`HTTP ${response.status}`);
        }

        const data = await response.json();
        const normalizedBadge = normalizeBadgeSrc(data?.badgeUrl || null);

        badgeCache.set(normalizedKey, normalizedBadge);
        persistBadge(normalizedKey, normalizedBadge);

        if (isMounted) {
          setBadge(normalizedBadge);
        }
      } catch {
        badgeCache.set(normalizedKey, null);
        persistBadge(normalizedKey, null);
        if (isMounted) {
          setBadge(null);
        }
      }
    };

    fetchBadge();

    return () => {
      isMounted = false;
    };
  }, [teamId, teamName, badgeUrl, normalizedKey, isHalaba]);

  if (isHalaba) {
    return <HalabaCrest size={size} className={className} />;
  }

  if (badge && !imgError) {
    return (
      <div
        style={{ width: size, height: size }}
        className={`relative rounded-full bg-neutral-900 border border-neutral-700/80 p-1 flex items-center justify-center shrink-0 shadow-sm overflow-hidden select-none transition-transform duration-200 ${className}`}
        title={teamName}
      >
        <img
          src={badge}
          alt={teamName}
          width={size}
          height={size}
          className={`w-full h-full object-contain transition-opacity duration-300 ${
            isLoaded ? 'opacity-100' : 'opacity-80'
          }`}
          onError={() => setImgError(true)}
          onLoad={() => setIsLoaded(true)}
          loading={priority || size >= 48 ? 'eager' : 'lazy'}
          decoding="async"
          referrerPolicy="no-referrer"
        />
      </div>
    );
  }

  return (
    <div
      style={{ width: size, height: size }}
      className={`rounded-full bg-neutral-800/90 border border-neutral-700/80 p-1 flex items-center justify-center text-center shrink-0 overflow-hidden select-none text-neutral-300 font-semibold shadow-sm ${className}`}
      title={teamName}
    >
      <span
        className="truncate max-w-full leading-tight text-center px-0.5 tracking-tight font-medium"
        style={{ fontSize: Math.max(9, Math.floor(size * 0.24)) }}
      >
        {teamName}
      </span>
    </div>
  );
};

export const TeamLogo = EthiopianClubLogo;
export default EthiopianClubLogo;
