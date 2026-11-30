import type { ColorDetails, Component, Configuration, Kind, Option, SelectionWrite, SophisticationDetails } from '@contracts/contracts-catalog/options';
import { formatMoney } from '@beirut-time/ui/foundation';

// An uncertain response is resolved only by an authoritative, exact matching saved intent.
export function matchesAcknowledgedSelection(config: Configuration, kind: Kind, body: SelectionWrite): boolean {
  if (config.revision <= body.expected_revision || config.brand_id !== body.brand_id ||
      config.base_model !== body.base_model || config.caliber !== body.caliber) return false;
  const saved = config.selections.find(selection => selection.kind === kind && selection.component === body.component);
  return !!saved && saved.option_id === body.option_id && saved.option_revision === body.option_revision &&
    JSON.stringify([...saved.reference_ids].sort()) === JSON.stringify([...body.reference_ids].sort());
}

export function hasActivePrice(option: Option): boolean {
  return option.kind !== 'sophistication' || (option.details.currency === 'USD' &&
    Number.isSafeInteger(option.details.price_minor) && option.details.price_minor >= 0);
}

export const COMPONENT_ORDER: Component[] = ['case','bezel','crystal','dial','markers','hands','crown','strap','bracelet','package'];
export const KIND_ORDER: Kind[] = ['material','color','dial','sophistication'];

const cents = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;

// US cents the brand lists for a choice; null when it lists none, so the price waits for the quote.
export function priceChange(kind: Kind, details: Option['details']): number | null {
  if (kind === 'dial') return null;
  if (kind === 'sophistication') {
    const finishing = details as SophisticationDetails;
    return finishing.currency === 'USD' ? cents(finishing.price_minor) : null;
  }
  return cents((details as ColorDetails).price_change_usd_minor);
}

/** US dollar cents in the one money shape every page uses. */
export function formatUsd(minor: number, locale: 'en' | 'ar'): string {
  return formatMoney(minor, 'USD', locale);
}

// The private request step reads one saved choice of each kind.
export function requestAccepts(config: Configuration): boolean {
  return new Set(config.selections.map(selection => selection.kind)).size === config.selections.length;
}
