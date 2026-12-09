/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      colors: {
        obsidian: '#05070D',
        slatecard: '#0E1428',
        slatepanel: '#141C36',
        slateborder: '#2B3658',
        crimson: '#E5243B',
        avengergold: '#FFC21A',
        arcblue: '#38BDF8',
        latveria: '#27E08A',
        multiverse: '#A78BFA',
        mutedsteel: '#CBD5E1',
      },
      fontFamily: {
        display: ['"Barlow Condensed"', '"Space Grotesk"', '"Arial Narrow"', 'Impact', 'system-ui', 'sans-serif'],
        sans: ['Inter', 'system-ui', '-apple-system', 'sans-serif'],
        mono: ['"JetBrains Mono"', 'ui-monospace', 'SFMono-Regular', 'monospace'],
      },
    },
  },
  plugins: [],
};
