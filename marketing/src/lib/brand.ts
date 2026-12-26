export const BRAND = {
  purple:   '#7851A9',
  lavender: '#CA9CE1',
  gold:     '#C2A76F',
  // Gold as LETTERING. The brand gold is 2.32:1 on white, below the 4.5:1
  // WCAG AA needs for text, and darkGold below only reaches 3.91. This is
  // 4.76:1. Use `gold` for fills, borders and strokes; use this for words.
  goldText: '#8A6F38',
  // Same reasoning as goldText: these two are used as lettering and miss AA
  // on white at their brand values (emerald 3.77:1, darkGold 3.91:1).
  emeraldText:  '#047857',   // 5.48:1
  darkGoldText: '#7A612F',   // 5.87:1
  crimson:  '#A20021',
  emerald:  '#059669',
  navy:     '#1e3a5f',
  darkGold: '#9a7d3a',
} as const;

export type Role = 'NEIGHBOR' | 'MERCHANT' | 'NONPROFIT' | 'CDFI' | 'MUNICIPAL';

export const ROLE_CONFIG: Record<Role, {
  label:   string;
  /** Fills, bars and rings — the role's brand colour, unchanged. */
  color:   string;
  /**
   * The same role colour, dark enough to be READ. `color` is used for both
   * fills and lettering, and three of the five fail WCAG AA as text on white:
   * emerald 3.77:1, gold 2.32:1, darkGold 3.91:1, against the 4.5:1 needed.
   * Darkening `color` itself would dull the fills, so text takes this instead.
   */
  textColor: string;
  inputRing: string;
  statement: string;
  tagline:   string;
}> = {
  NEIGHBOR: {
    label:     'Neighbor',
    color:     BRAND.emerald,
    textColor: '#047857',
    inputRing: 'focus:ring-emerald-400/40',
    statement: 'I want to shop local without paying more for it.',
    tagline:   'Save about 10% on every local purchase. Fund causes you love automatically.',
  },
  MERCHANT: {
    label:     'Merchant',
    color:     BRAND.gold,
    textColor: BRAND.goldText,
    inputRing: 'focus:ring-amber-400/40',
    statement: "I run a business and I'm tired of giving 30% to platforms that don't care about my city.",
    tagline:   'Keep 89% of your net profit. Build a loyal local customer base.',
  },
  NONPROFIT: {
    label:     'Nonprofit',
    color:     BRAND.crimson,
    textColor: BRAND.crimson,   // 8.21:1 — already fine
    inputRing: 'focus:ring-red-400/40',
    statement: 'I run a nonprofit and I want recurring funding without writing one more grant.',
    tagline:   'Receive 10% of local merchant profit automatically — no fundraising required.',
  },
  CDFI: {
    label:     'CDFI Partner',
    color:     BRAND.darkGold,
    textColor: '#7A612F',
    inputRing: 'focus:ring-yellow-600/40',
    statement: 'I fund small businesses in underserved communities and want to back the ones that are already empowering their communities.',
    tagline:   'Find and support mission-aligned businesses already building roots in their community.',
  },
  MUNICIPAL: {
    label:     'Municipal Partner',
    color:     BRAND.navy,
    textColor: BRAND.navy,      // 11.5:1 — already fine
    inputRing: 'focus:ring-blue-900/40',
    statement: 'I work in city government and want to strengthen economic activity within my community.',
    tagline:   'Track local spend retention and support small business without new programs.',
  },
};

export function fadeUp(delay = 0) {
  return {
    initial:   { opacity: 0, y: 24 },
    whileInView: { opacity: 1, y: 0 },
    viewport:  { once: true },
    transition: { duration: 0.55, delay, ease: [0.22, 1, 0.36, 1] },
  } as const;
}

export function fadeIn(delay = 0) {
  return {
    initial:   { opacity: 0 },
    animate:   { opacity: 1 },
    transition: { duration: 0.4, delay },
  } as const;
}
