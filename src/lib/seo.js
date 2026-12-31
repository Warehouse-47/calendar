function cleanBaseUrl(raw) {
  const value = String(raw ?? '').trim();
  if (!value) {
    return 'https://example.com';
  }

  return value.replace(/\/$/, '');
}

// Lazy lifecycle hook so buildEventStructuredData can express past events
// correctly (schema.org has no EventPassed; the date itself + potentialAction
// omission carries it — we simply stop advertising startDate in the future).
async function eventLifecycle(event) {
  try {
    const { computeLifecycle } = await import('./events-core.js');
    return computeLifecycle(event);
  } catch {
    return '';
  }
}

export function getSiteBaseUrl(raw = import.meta.env.PUBLIC_SITE_URL) {
  return cleanBaseUrl(raw);
}

export function toAbsoluteUrl(pathname, rawBaseUrl = import.meta.env.PUBLIC_SITE_URL) {
  const baseUrl = cleanBaseUrl(rawBaseUrl);

  if (/^https?:\/\//i.test(pathname)) {
    return pathname;
  }

  const normalizedPath = pathname.startsWith('/') ? pathname : `/${pathname}`;
  return `${baseUrl}${normalizedPath}`;
}

export function serializeJsonLd(data) {
  return JSON.stringify(data).replace(/</g, '\\u003c');
}

export function parseDateToIso(dateInput) {
  const text = String(dateInput ?? '').trim();
  if (!text) {
    return '';
  }

  const parsed = Date.parse(text);
  if (Number.isNaN(parsed)) {
    return '';
  }

  return new Date(parsed).toISOString();
}

export function buildOrganizationStructuredData(rawBaseUrl = import.meta.env.PUBLIC_SITE_URL) {
  const baseUrl = cleanBaseUrl(rawBaseUrl);

  return {
    '@context': 'https://schema.org',
    '@type': 'Organization',
    name: 'Warehouse47',
    url: baseUrl,
    description: 'Brand-focused event discovery and venue programming platform.',
    // Logo tells Google which image to associate with the brand entity.
    logo: {
      '@type': 'ImageObject',
      url: `${baseUrl}/favicon-512.png`,
      width: 512,
      height: 512,
    },
    // sameAs builds the knowledge-graph entity links (owner's public surfaces).
    sameAs: [
      'https://warehouse47.com/',
      'https://www.instagram.com/warehouse47',
      'https://hub.warehouse47.com/',
    ],
    address: {
      '@type': 'PostalAddress',
      addressCountry: 'IN',
    },
  };
}

export function buildWebsiteStructuredData(rawBaseUrl = import.meta.env.PUBLIC_SITE_URL) {
  const baseUrl = cleanBaseUrl(rawBaseUrl);

  return {
    '@context': 'https://schema.org',
    '@type': 'WebSite',
    name: 'Warehouse47 Calendar',
    url: baseUrl,
  };
}

export function buildCollectionPageStructuredData({ path, name, description }, rawBaseUrl = import.meta.env.PUBLIC_SITE_URL) {
  return {
    '@context': 'https://schema.org',
    '@type': 'CollectionPage',
    name,
    description,
    url: toAbsoluteUrl(path, rawBaseUrl),
  };
}

export function buildItemListStructuredData({ path, name, items }, rawBaseUrl = import.meta.env.PUBLIC_SITE_URL) {
  return {
    '@context': 'https://schema.org',
    '@type': 'ItemList',
    name,
    url: toAbsoluteUrl(path, rawBaseUrl),
    itemListElement: items.map((item, index) => ({
      '@type': 'ListItem',
      position: index + 1,
      name: item.name,
      url: toAbsoluteUrl(item.url, rawBaseUrl),
    })),
  };
}

export async function buildEventStructuredData({ path, event }, rawBaseUrl = import.meta.env.PUBLIC_SITE_URL) {
  const startDate = parseDateToIso(event.dateDisplay);
  const lifecycle = await eventLifecycle(event);
  const isHistory = lifecycle === 'HISTORY';
  const locationParts = String(event.locationDisplay ?? '')
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);

  return {
    '@context': 'https://schema.org',
    '@type': 'Event',
    name: event.title,
    url: toAbsoluteUrl(path, rawBaseUrl),
    description: event.about || event.remark || `Discover ${event.title} on Warehouse47 Calendar.`,
    eventAttendanceMode: 'https://schema.org/OfflineEventAttendanceMode',
    // schema.org has no EventPassed in the core vocabulary Google consumes;
    // past events are expressed by their (past) startDate and non-future offer.
    eventStatus: 'https://schema.org/EventScheduled',
    ...(startDate && !isHistory ? { startDate } : {}),
    ...(isHistory ? { previousStartDate: startDate || undefined } : {}),
    location: {
      '@type': 'Place',
      name: event.venue || event._normalized?.venue || locationParts[0] || 'Venue TBA',
      address: {
        '@type': 'PostalAddress',
        addressLocality: event._normalized?.city || locationParts[0] || '',
        addressCountry: event._normalized?.country || locationParts[1] || '',
      },
    },
    organizer: {
      '@type': 'Organization',
      name: 'Warehouse47',
      url: toAbsoluteUrl('/', rawBaseUrl),
    },
    keywords: [event.category, event.partnershipCategories].filter(Boolean).join(', '),
  };
}
