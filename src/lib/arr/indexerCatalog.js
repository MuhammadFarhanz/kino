/**
 * Generic Indexer Protocol Templates — zero third-party tracker domains are
 * bundled or enabled by default. Users connect their own Torznab (Prowlarr /
 * Jackett), UNIT3D, RSS, HTML/Cardigann, or external JSON preset URLs.
 */
export const INDEXER_CATALOG = [
  {
    definitionId: 'torznab',
    name: 'Torznab Feed (Prowlarr / Jackett)',
    privacy: 'private',
    protocol: 'torznab',
    categories: ['Movies', 'TV', 'Anime'],
    description: 'Connect any indexer exposed by your own Prowlarr or Jackett server via Torznab XML.',
    defaultUrl: '',
    urlPlaceholder: 'http://localhost:9696/1/api',
    fields: [
      { key: 'apiKey', label: 'API Key', placeholder: 'Paste Torznab API key', secret: true }
    ]
  },
  {
    definitionId: 'unit3d',
    name: 'UNIT3D API',
    privacy: 'private',
    protocol: 'unit3d',
    categories: ['Movies', 'TV', 'Anime'],
    description: 'Connect any UNIT3D-compatible server with its base URL and your personal API token.',
    defaultUrl: '',
    urlPlaceholder: 'https://indexer.example.com',
    fields: [
      { key: 'apiKey', label: 'API Token', placeholder: 'Paste your API token', secret: true, required: true }
    ]
  },
  {
    definitionId: 'custom-rss',
    name: 'Custom RSS Feed',
    privacy: 'private',
    protocol: 'rss',
    categories: ['Movies', 'TV', 'Anime'],
    description: 'Connect any standard RSS or Torznab-compatible feed URL (supports {query} placeholder).',
    defaultUrl: '',
    urlPlaceholder: 'https://indexer.example.com/rss?q={query}',
    fields: [
      { key: 'apiKey', label: 'API Key / Passkey (optional)', placeholder: 'Optional key', secret: true },
      { key: 'cookie', label: 'Cookie (optional)', placeholder: 'Optional cookie header', secret: true }
    ]
  }
];

export const SUPPORTED_INDEXER_PROTOCOLS = new Set(['torznab', 'rss', 'unit3d', 'html', 'json']);

export function catalogEntryById(definitionId) {
  return INDEXER_CATALOG.find((c) => c.definitionId === definitionId) ?? null;
}

export function defaultConfiguredIndexers() {
  return [];
}
