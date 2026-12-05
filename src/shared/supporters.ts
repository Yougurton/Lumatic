// SPDX-License-Identifier: GPL-2.0-only
/**
 * Boosty supporters list shared between the Lumatic website and the editor's Settings -> Supporters tab.
 * Tiers match https://boosty.to/yougurton (Sponsor, Supporter, Tipper).
 */

export const BOOSTY_URL = 'https://boosty.to/yougurton';
export const DISCORD_URL = 'https://discord.gg/unGxjhVc8w';

export interface SupporterTier {
  id: 'sponsor' | 'supporter';
  name: string;
  nameRu: string;
  price: string;
  highlighted: boolean;
  /** Add Boosty subscriber names here to display them on both the website and in the editor. */
  names: readonly string[];
}

export const SUPPORTER_TIERS: readonly SupporterTier[] = [
  {
    id: 'sponsor',
    name: 'Sponsor',
    nameRu: 'Спонсоры (Sponsor)',
    price: '$10 / 881 ₽',
    highlighted: true,
    names: [],
  },
  {
    id: 'supporter',
    name: 'Supporter',
    nameRu: 'Поддержавшие (Supporter)',
    price: '$5 / 441 ₽',
    highlighted: false,
    names: [],
  },
];
