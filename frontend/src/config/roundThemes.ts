export interface RoundVisualTheme {
  id: number;
  code: string;
  accentHex: string;
  badgeText: string;
  badgeBg: string;
  badgeBorder: string;
  glowStyle: string;
  heroTitle: string;
}

export const ROUND_THEMES: Record<number, RoundVisualTheme> = {
  1: {
    id: 1,
    code: 'PHASE 01 • ASSEMBLE THE SCENE',
    accentHex: '#FFC21A',
    badgeText: 'text-[#FDE68A]',
    badgeBg: 'bg-[#FFC21A]/15',
    badgeBorder: 'border-[#FFC21A]/50',
    glowStyle: 'rgba(255, 194, 26, 0.2)',
    heroTitle: 'AVENGERS ASSEMBLE',
  },
  2: {
    id: 2,
    code: 'PHASE 02 • ROGUE INTERROGATION',
    accentHex: '#E5243B',
    badgeText: 'text-[#FECDD3]',
    badgeBg: 'bg-[#E5243B]/15',
    badgeBorder: 'border-[#E5243B]/55',
    glowStyle: 'rgba(229, 36, 59, 0.22)',
    heroTitle: 'ULTRON OVERRIDE',
  },
  3: {
    id: 3,
    code: 'PHASE 03 • MULTIVERSE FORENSICS',
    accentHex: '#A78BFA',
    badgeText: 'text-[#EDE9FE]',
    badgeBg: 'bg-[#A78BFA]/15',
    badgeBorder: 'border-[#A78BFA]/55',
    glowStyle: 'rgba(167, 139, 250, 0.22)',
    heroTitle: 'SPOT THE ANOMALY',
  },
  4: {
    id: 4,
    code: "PHASE 04 • DOOM'S FORGE",
    accentHex: '#27E08A',
    badgeText: 'text-[#A7F3D0]',
    badgeBg: 'bg-[#27E08A]/15',
    badgeBorder: 'border-[#27E08A]/55',
    glowStyle: 'rgba(39, 224, 138, 0.22)',
    heroTitle: 'VILLAIN ARCHITECT',
  },
  5: {
    id: 5,
    code: 'PHASE 05 • FINAL SHOWDOWN',
    accentHex: '#FFC21A',
    badgeText: 'text-[#FEF08A]',
    badgeBg: 'bg-[#FFC21A]/15',
    badgeBorder: 'border-[#FFC21A]/55',
    glowStyle: 'rgba(255, 194, 26, 0.26)',
    heroTitle: 'THE DOOMSDAY VAULT',
  },
};
