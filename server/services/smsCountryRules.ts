import { db } from '../db.ts';
import type { ProviderCountryPriceItem } from '../../src/utils/multiProviderCatalog.ts';

export type SmsCountryRuleMode = 'exclude' | 'only_allowed';

export interface SmsCountryRule {
  mode: SmsCountryRuleMode;
  allowedIds: string[];
  blockedIds: string[];
}

export type SmsCountryRuleMap = Record<string, SmsCountryRule>;

export interface AnnotatedProviderCountryItem extends ProviderCountryPriceItem {
  importedServiceId?: number | null;
  hiddenForUsers?: boolean;
  inAllowedList?: boolean;
  inBlockedList?: boolean;
}

const RULES_SETTING_KEY = 'sms_country_rules_json';

export function getSmsCountryRuleKey(providerId: string, serviceId: string): string {
  return `${providerId.trim().toLowerCase()}:${serviceId.trim().toLowerCase()}`;
}

export function normalizeSmsCountryRule(raw?: Partial<SmsCountryRule> | null): SmsCountryRule {
  const mode: SmsCountryRuleMode = raw?.mode === 'only_allowed' ? 'only_allowed' : 'exclude';
  const cleanList = (arr: unknown): string[] => {
    if (!Array.isArray(arr)) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of arr) {
      const val = String(item ?? '').trim().toLowerCase();
      if (!val || seen.has(val)) continue;
      seen.add(val);
      out.push(val);
    }
    return out;
  };
  return {
    mode,
    allowedIds: cleanList(raw?.allowedIds),
    blockedIds: cleanList(raw?.blockedIds),
  };
}

export function loadAllSmsCountryRules(): SmsCountryRuleMap {
  const rawJson = db.getSetting(RULES_SETTING_KEY, '{}');
  try {
    const parsed = JSON.parse(rawJson) as Record<string, Partial<SmsCountryRule>>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const result: SmsCountryRuleMap = {};
    for (const [key, val] of Object.entries(parsed)) {
      result[key.trim().toLowerCase()] = normalizeSmsCountryRule(val);
    }
    return result;
  } catch {
    return {};
  }
}

export function getSmsCountryRule(providerId: string, serviceId: string): SmsCountryRule {
  const map = loadAllSmsCountryRules();
  const key = getSmsCountryRuleKey(providerId, serviceId);
  return map[key] ?? { mode: 'exclude', allowedIds: [], blockedIds: [] };
}

export function saveSmsCountryRule(
  providerId: string,
  serviceId: string,
  rule: Partial<SmsCountryRule>
): SmsCountryRule {
  const map = loadAllSmsCountryRules();
  const key = getSmsCountryRuleKey(providerId, serviceId);
  const normalized = normalizeSmsCountryRule(rule);
  if (
    normalized.mode === 'exclude' &&
    normalized.allowedIds.length === 0 &&
    normalized.blockedIds.length === 0
  ) {
    delete map[key];
  } else {
    map[key] = normalized;
  }
  db.setSetting(RULES_SETTING_KEY, JSON.stringify(map));
  return normalized;
}

export type CountryRuleAction =
  | 'set_mode'
  | 'allow'
  | 'allow_only_this'
  | 'remove'
  | 'restore'
  | 'reset';

export function mutateSmsCountryRule(
  current: SmsCountryRule,
  input: {
    action: CountryRuleAction;
    countryId?: string;
    mode?: SmsCountryRuleMode;
  }
): SmsCountryRule {
  const rule = normalizeSmsCountryRule(current);
  const cid = String(input.countryId ?? '').trim().toLowerCase();

  if (input.action === 'reset') {
    return { mode: 'exclude', allowedIds: [], blockedIds: [] };
  }

  if (input.action === 'set_mode') {
    return normalizeSmsCountryRule({
      ...rule,
      mode: input.mode === 'only_allowed' ? 'only_allowed' : 'exclude',
    });
  }

  if (!cid) return rule;

  if (input.action === 'allow_only_this') {
    return normalizeSmsCountryRule({
      mode: 'only_allowed',
      allowedIds: [...rule.allowedIds, cid],
      blockedIds: rule.blockedIds.filter((id) => id !== cid),
    });
  }

  if (input.action === 'allow') {
    return normalizeSmsCountryRule({
      ...rule,
      allowedIds: [...rule.allowedIds, cid],
      blockedIds: rule.blockedIds.filter((id) => id !== cid),
    });
  }

  if (input.action === 'remove') {
    return normalizeSmsCountryRule({
      ...rule,
      allowedIds: rule.allowedIds.filter((id) => id !== cid),
      blockedIds: [...rule.blockedIds, cid],
    });
  }

  if (input.action === 'restore') {
    return normalizeSmsCountryRule({
      ...rule,
      blockedIds: rule.blockedIds.filter((id) => id !== cid),
    });
  }

  return rule;
}

export function isCountryVisibleToCustomers(countryId: string, rule: SmsCountryRule): boolean {
  const cid = countryId.trim().toLowerCase();
  if (!cid) return false;
  if (rule.mode === 'only_allowed') {
    return rule.allowedIds.includes(cid);
  }
  return !rule.blockedIds.includes(cid);
}

/**
 * Applies admin country visibility rules to a live country list.
 * - For customers (`includeHiddenForAdmin = false`): returns ONLY allowed/visible countries.
 * - For admins (`includeHiddenForAdmin = true`): returns all countries annotated with rule flags.
 */
export function applySmsCountryRule<T extends ProviderCountryPriceItem>(
  countries: T[],
  rule: SmsCountryRule,
  includeHiddenForAdmin = false
): Array<T & { hiddenForUsers: boolean; inAllowedList: boolean; inBlockedList: boolean }> {
  const normalized = normalizeSmsCountryRule(rule);
  const allowedSet = new Set(normalized.allowedIds);
  const blockedSet = new Set(normalized.blockedIds);

  const annotated = countries.map((country) => {
    const cid = country.countryId.trim().toLowerCase();
    const inAllowedList = allowedSet.has(cid);
    const inBlockedList = blockedSet.has(cid);
    const visible =
      normalized.mode === 'only_allowed' ? inAllowedList : !inBlockedList;
    return {
      ...country,
      hiddenForUsers: !visible,
      inAllowedList,
      inBlockedList,
    };
  });

  if (includeHiddenForAdmin) {
    return annotated;
  }
  return annotated.filter((c) => !c.hiddenForUsers);
}
