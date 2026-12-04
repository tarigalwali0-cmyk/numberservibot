import type { SmsEndpointMappingRecord } from '../types';

/**
 * Filters configured SMS endpoint mappings in real-time by button label,
 * provider name, or service_id (case-insensitive substring match).
 */
export function filterSmsEndpointMappings(
  mappings: ReadonlyArray<SmsEndpointMappingRecord>,
  query: string
): SmsEndpointMappingRecord[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...mappings];
  return mappings.filter(
    (m) =>
      m.buttonLabel.toLowerCase().includes(q) ||
      m.providerName.toLowerCase().includes(q) ||
      m.service_id.toLowerCase().includes(q)
  );
}
