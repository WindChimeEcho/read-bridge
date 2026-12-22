export type ReadingTheme = 'paper' | 'light' | 'dark'

export interface ReadingThemePalette {
  canvas: string
  surface: string
  chromeBg: string
  elevated: string
  muted: string
  textPrimary: string
  textSecondary: string
  accent: string
  accentContrastText: string
  highlightBg: string
  tocActiveBorder: string
  tocActiveText: string
  ttsSentenceBg: string
  ttsWordBg: string
  ttsWordText: string
  ttsWordUnderline: string
  border: string
  borderSecondary: string
  codeBg: string
  codeBorder: string
  blockquoteBorder: string
}

export const READING_THEME_PALETTES: Record<ReadingTheme, ReadingThemePalette> = {
  paper: {
    canvas: '#FAF8F5',
    surface: '#FFFFFF',
    chromeBg: '#F6F3EC',
    elevated: '#FFFFFF',
    muted: '#EFECE6',
    textPrimary: '#26231F',
    textSecondary: '#716B62',
    accent: '#2F7D5D',
    accentContrastText: '#FFFFFF',
    highlightBg: '#E9F2EC',
    tocActiveBorder: '#B7D7C7',
    tocActiveText: '#236349',
    ttsSentenceBg: 'rgba(56, 138, 104, 0.10)',
    ttsWordBg: 'rgba(74, 168, 132, 0.26)',
    ttsWordText: '#114232',
    ttsWordUnderline: '#388A68',
    border: '#E6E1D6',
    borderSecondary: '#EAE5DA',
    codeBg: '#EFECE6',
    codeBorder: '#DFD9CC',
    blockquoteBorder: '#CFC7B8',
  },
  light: {
    canvas: '#FFFFFF',
    surface: '#FFFFFF',
    chromeBg: '#FFFFFF',
    elevated: '#FFFFFF',
    muted: '#F3F4F6',
    textPrimary: '#18181B',
    textSecondary: '#71717A',
    accent: '#2F7D5D',
    accentContrastText: '#FFFFFF',
    highlightBg: '#EDF6F0',
    tocActiveBorder: '#BCE0CD',
    tocActiveText: '#236349',
    ttsSentenceBg: 'rgba(56, 138, 104, 0.08)',
    ttsWordBg: 'rgba(74, 168, 132, 0.24)',
    ttsWordText: '#114232',
    ttsWordUnderline: '#388A68',
    border: '#E5E7EB',
    borderSecondary: '#E5E7EB',
    codeBg: '#F6F8FA',
    codeBorder: '#D1D9E0',
    blockquoteBorder: '#D1D9E0',
  },
  dark: {
    canvas: '#16161A',
    surface: '#202026',
    chromeBg: '#1B1B21',
    elevated: '#26262E',
    muted: '#2A2A32',
    textPrimary: '#D4D4D8',
    textSecondary: '#9CA3AF',
    accent: '#52B78F',
    accentContrastText: '#0F1A15',
    highlightBg: '#1B2823',
    tocActiveBorder: '#2D5947',
    tocActiveText: '#86DFB9',
    ttsSentenceBg: 'rgba(74, 168, 132, 0.12)',
    ttsWordBg: 'rgba(74, 168, 132, 0.30)',
    ttsWordText: '#C9F2E1',
    ttsWordUnderline: '#4AA884',
    border: '#2E2E38',
    borderSecondary: '#363642',
    codeBg: '#1E1E26',
    codeBorder: '#32323E',
    blockquoteBorder: '#3F3F4E',
  },
}

export function isReadingTheme(value: unknown): value is ReadingTheme {
  return value === 'paper' || value === 'light' || value === 'dark'
}

export function getEffectiveTextColor(
  readingTheme: ReadingTheme,
  lightModeTextColor: string,
  darkModeTextColor: string,
  useCustomTextColor: boolean
): string {
  if (!useCustomTextColor) {
    return READING_THEME_PALETTES[readingTheme].textPrimary
  }
  return readingTheme === 'dark' ? darkModeTextColor : lightModeTextColor
}

export function applyReadingThemeCSSVars(
  root: HTMLElement,
  readingTheme: ReadingTheme,
  effectiveTextColor: string
): void {
  const palette = READING_THEME_PALETTES[readingTheme]
  root.dataset.readingTheme = readingTheme
  delete root.dataset.accentPreset
  root.style.setProperty('--rb-bg-canvas', palette.canvas)
  root.style.setProperty('--rb-bg-surface', palette.surface)
  root.style.setProperty('--rb-bg-chrome', palette.chromeBg)
  root.style.setProperty('--rb-bg-elevated', palette.elevated)
  root.style.setProperty('--rb-bg-muted', palette.muted)
  root.style.setProperty('--rb-text-primary', effectiveTextColor)
  root.style.setProperty('--rb-text-secondary', palette.textSecondary)
  root.style.setProperty('--rb-accent', palette.accent)
  root.style.setProperty('--rb-accent-contrast', palette.accentContrastText)
  root.style.setProperty('--rb-highlight-bg', palette.highlightBg)
  root.style.setProperty('--rb-toc-active-border', palette.tocActiveBorder)
  root.style.setProperty('--rb-toc-active-text', palette.tocActiveText)
  root.style.setProperty('--rb-tts-sentence-bg', palette.ttsSentenceBg)
  root.style.setProperty('--rb-tts-word-bg', palette.ttsWordBg)
  root.style.setProperty('--rb-tts-word-text', palette.ttsWordText)
  root.style.setProperty('--rb-tts-word-underline', palette.ttsWordUnderline)
  root.style.setProperty('--rb-border', palette.border)
  root.style.setProperty('--rb-code-bg', palette.codeBg)
  root.style.setProperty('--rb-code-border', palette.codeBorder)
  root.style.setProperty('--rb-blockquote-border', palette.blockquoteBorder)
  root.style.setProperty('--card-bg-color', palette.muted)
  root.style.setProperty('--primary-text-color', effectiveTextColor)
}
