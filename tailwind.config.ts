import type { Config } from 'tailwindcss';

const config: Config = {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        obsidian: '#080808',
        panel: '#0E0E0E',
        surface: '#151515',
        elevated: '#1C1C1C',
        hairline: '#242424',
        borderStrong: '#383838',
        ink: '#F5F5F5',
        inkMuted: '#969696',
        inkDim: '#5E5E5E',
      },
      fontFamily: {
        sans: ['Inter', 'system-ui', '-apple-system', 'sans-serif'],
        mono: ['JetBrains Mono', 'ui-monospace', 'SFMono-Regular', 'monospace'],
      },
    },
  },
  plugins: [],
};

export default config;
