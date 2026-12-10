// The approved candidate reuses the historical rail definition and icon
// registry from the classic renderer instead of maintaining a second list.
import '../../renderer/modules/icons.js';
import '../../renderer/modules/ui-app-rail.js';

export interface AppRailItem {
  module: string;
  id: string;
  icon: string;
  labelKey: string;
  fallback: string;
}

type LegacyRoot = {
  APP_RAIL_ITEMS?: AppRailItem[];
  hydrateUiIcons?: (root?: Element | Document | null) => void;
};

const root = globalThis as unknown as LegacyRoot;

export const APP_RAIL_ITEMS: AppRailItem[] = root.APP_RAIL_ITEMS ?? [];

export function hydrateUiIcons(element: Element | null): void {
  if (element && typeof root.hydrateUiIcons === 'function') root.hydrateUiIcons(element);
}
