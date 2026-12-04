import assert from 'node:assert/strict';
import test from 'node:test';
import type { SmsEndpointMappingRecord } from '../types';
import { filterSmsEndpointMappings } from './smsMappingsFilter';

const sampleMappings: SmsEndpointMappingRecord[] = [
  {
    id: 'm1',
    buttonLabel: '🇸🇦 WhatsApp Saudi Arabia (GrizzlySMS)',
    providerId: 'grizzlysms',
    providerName: 'GrizzlySMS',
    endpointUrl: 'https://api.grizzlysms.com/stubs/handler_api.php',
    protocol: 'sms-activate-compat',
    country_id: '53',
    countryName: 'Saudi Arabia',
    service_id: 'wa',
    serviceName: 'WhatsApp',
    priceUsd: 1.5,
    rowWidth: 'full',
    commandCallback: 'buy_sms:grizzlysms:wa:53',
    isActive: true,
    createdAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'm2',
    buttonLabel: '🇬🇧 Telegram UK (SMSPool)',
    providerId: 'smspool',
    providerName: 'SMSPool',
    endpointUrl: 'https://api.smspool.net',
    protocol: 'smspool-rest',
    country_id: '16',
    countryName: 'United Kingdom',
    service_id: 'tg',
    serviceName: 'Telegram',
    priceUsd: 1.15,
    rowWidth: 'half',
    commandCallback: 'buy_sms:smspool:tg:16',
    isActive: false,
    createdAt: '2026-01-01T00:00:00.000Z',
  },
];

test('filterSmsEndpointMappings filters by buttonLabel, providerName, and service_id', () => {
  assert.equal(filterSmsEndpointMappings(sampleMappings, '').length, 2);
  assert.equal(filterSmsEndpointMappings(sampleMappings, '   ').length, 2);

  // Match by buttonLabel
  const byLabel = filterSmsEndpointMappings(sampleMappings, 'saudi');
  assert.equal(byLabel.length, 1);
  assert.equal(byLabel[0].id, 'm1');

  // Match by providerName
  const byProvider = filterSmsEndpointMappings(sampleMappings, 'smspool');
  assert.equal(byProvider.length, 1);
  assert.equal(byProvider[0].id, 'm2');

  // Match by service_id
  const byServiceId = filterSmsEndpointMappings(sampleMappings, 'TG');
  assert.equal(byServiceId.length, 1);
  assert.equal(byServiceId[0].id, 'm2');

  // No matches
  assert.equal(filterSmsEndpointMappings(sampleMappings, 'discord').length, 0);
});
