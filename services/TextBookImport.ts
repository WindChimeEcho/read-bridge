import { BOOK_MIME_TYPE } from '@/constants/book'
import { UPLOAD_CONFIG } from '@/constants/upload'
import { processBook } from '@/services/BookService'
import type { Book } from '@/types/book'
import { sha256Hex } from '@/utils/hash'

export type QuickTextFormatMode = 'auto' | 'txt' | 'md'
export type ResolvedQuickTextFormat = 'txt' | 'md'

export interface QuickTextBookInput {
  content: string
  title?: string
  formatMode?: QuickTextFormatMode
  fallbackTitle?: string
}

export interface QuickTextBookResult {
  book: Book
  resolvedFormat: ResolvedQuickTextFormat
}

const MAX_DERIVED_TITLE_LENGTH = 40
const MAX_H1_TITLE_LENGTH = 60
const DETECT_SAMPLE_CHARS = 32_000
const MAX_TITLE_SCAN_LINE_CHARS = 512

function normalizeLineEndings(text: string): string {
  return text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
}

function cleanInlineMarkdown(line: string): string {
  const bounded = line.length > MAX_TITLE_SCAN_LINE_CHARS
    ? line.slice(0, MAX_TITLE_SCAN_LINE_CHARS)
    : line
  return bounded
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__)(.*?)\1/g, '$2')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
}

function truncateTitle(title: string, maxLength: number): string {
  const chars = Array.from(title)
  if (chars.length <= maxLength) return title
  return `${chars.slice(0, maxLength).join('').trimEnd()}…`
}

function hasAtLeastTwoListLines(sample: string): boolean {
  const listLineRe = /^[ \t]*(?:[-*+]|\d+\.)[ \t]+\S/gm
  let count = 0
  while (listLineRe.exec(sample) !== null) {
    count += 1
    if (count >= 2) return true
  }
  return false
}

/**
 * 启发式识别粘贴文本更适合按 Markdown 还是纯文本解析：
 * - 仅扫描前 32,000 字符，避免超大文本实时编辑阻塞主线程；
 * - 强信号（ATX 标题、围栏代码块、表格分隔行）命中即判为 Markdown；
 * - 弱信号（引用、多行列表、链接/图片、粗体/行内代码、分割线）命中 2 类以上判为 Markdown。
 */
export function detectQuickTextFormat(content: string): ResolvedQuickTextFormat {
  const sample = normalizeLineEndings(content.slice(0, DETECT_SAMPLE_CHARS)).trim()
  if (!sample) return 'txt'

  const hasAtxHeading = /^#{1,6}[ \t]+\S/m.test(sample)
  const hasFencedCode = /^[ \t]*(?:```|~~~)/m.test(sample)
  const hasMarkdownTable = /^\|?[ \t]*:?-{3,}:?[ \t]*(?:\|[ \t]*:?-{3,}:?[ \t]*)+\|?[ \t]*$/m.test(sample)

  if (hasAtxHeading || hasFencedCode || hasMarkdownTable) {
    return 'md'
  }

  let weakSignals = 0
  if (/^>[ \t]+\S/m.test(sample)) weakSignals += 1
  if (hasAtLeastTwoListLines(sample)) weakSignals += 1
  if (/!?\[[^\]\n]+\]\((?:https?:\/\/|\/|#)[^)\s]+\)/.test(sample)) weakSignals += 1
  if (/\*\*[^*\n]+\*\*/.test(sample) || /`[^`\n]+`/.test(sample)) weakSignals += 1
  if (/^(?:---|\*\*\*|___)[ \t]*$/m.test(sample)) weakSignals += 1

  return weakSignals >= 2 ? 'md' : 'txt'
}

export function resolveQuickTextFormat(
  content: string,
  formatMode: QuickTextFormatMode = 'auto',
): ResolvedQuickTextFormat {
  if (formatMode === 'txt' || formatMode === 'md') {
    return formatMode
  }
  return detectQuickTextFormat(content)
}

/**
 * 当用户未手动输入书名时，从正文智能推导标题：
 * 1. Markdown 模式按行跳过围栏代码块后优先提取首个 H1（# 标题）
 * 2. 否则取正文首行有效文本并清理常见 Markdown 前缀，过长截断
 * 3. 仍为空时退回默认兜底标题
 */
export function deriveQuickBookTitle(
  content: string,
  resolvedFormat: ResolvedQuickTextFormat,
  fallbackTitle = 'Untitled',
): string {
  const normalized = normalizeLineEndings(content.slice(0, DETECT_SAMPLE_CHARS))
  const fallback = fallbackTitle.trim() || 'Untitled'
  const lines = normalized.split('\n')

  if (resolvedFormat === 'md') {
    let inFence = false
    let fenceChar = ''
    let fenceLen = 0

    for (const rawLine of lines) {
      const trimmed = rawLine.trim()
      const fenceMatch = trimmed.match(/^(```+|~~~+)(.*)$/)
      if (fenceMatch) {
        if (!inFence) {
          inFence = true
          fenceChar = fenceMatch[1][0]
          fenceLen = fenceMatch[1].length
        } else if (
          fenceMatch[1][0] === fenceChar &&
          fenceMatch[1].length >= fenceLen &&
          fenceMatch[2].trim() === ''
        ) {
          inFence = false
          fenceChar = ''
          fenceLen = 0
        }
        continue
      }
      if (inFence || !trimmed) continue

      const boundedLine = trimmed.length > MAX_TITLE_SCAN_LINE_CHARS
        ? trimmed.slice(0, MAX_TITLE_SCAN_LINE_CHARS)
        : trimmed
      if (/^#[ \t]+\S/.test(boundedLine)) {
        const headingBody = boundedLine
          .replace(/^#[ \t]+/, '')
          .replace(/[ \t]+#+$/, '')
          .trim()
        const h1Title = cleanInlineMarkdown(headingBody)
        if (h1Title) {
          return truncateTitle(h1Title, MAX_H1_TITLE_LENGTH)
        }
      }
    }
  }

  let inFence = false
  let fenceChar = ''
  let fenceLen = 0

  for (const rawLine of lines) {
    const trimmed = rawLine.trim()
    const fenceMatch = trimmed.match(/^(```+|~~~+)(.*)$/)
    if (fenceMatch) {
      if (!inFence) {
        inFence = true
        fenceChar = fenceMatch[1][0]
        fenceLen = fenceMatch[1].length
      } else if (
        fenceMatch[1][0] === fenceChar &&
        fenceMatch[1].length >= fenceLen &&
        fenceMatch[2].trim() === ''
      ) {
        inFence = false
        fenceChar = ''
        fenceLen = 0
      }
      continue
    }
    if (inFence && resolvedFormat === 'md') continue
    if (!trimmed) continue
    if (/^(?:---|\*\*\*|___)$/.test(trimmed)) continue

    const boundedLine = trimmed.length > MAX_TITLE_SCAN_LINE_CHARS
      ? trimmed.slice(0, MAX_TITLE_SCAN_LINE_CHARS)
      : trimmed
    const strippedPrefix = boundedLine
      .replace(/^#{1,6}[ \t]+/, '')
      .replace(/^>[ \t]*/, '')
      .replace(/^(?:[-*+]|\d+\.)[ \t]+/, '')
      .replace(/[ \t]+#+$/, '')
      .trim()

    const candidate = cleanInlineMarkdown(strippedPrefix)
    if (candidate) {
      return truncateTitle(candidate, MAX_DERIVED_TITLE_LENGTH)
    }
  }

  return fallback
}

/**
 * 快速估算生成的章节数量，用于粘贴弹窗的轻量预览提示。
 * 与 services/MD.ts 的分章逻辑保持一致（H2 作为章节边界，首个 H2 之前有正文则计入序章）。
 */
export function estimateQuickTextChapters(
  content: string,
  resolvedFormat: ResolvedQuickTextFormat,
): number {
  const normalized = normalizeLineEndings(content).trim()
  if (!normalized) return 0
  if (resolvedFormat === 'txt') return 1

  const lines = normalized.split('\n')
  let inFence = false
  let fenceChar = ''
  let fenceLen = 0
  let sawH1 = false
  let hasPrefaceContent = false
  let h2Count = 0
  let currentH2HasContent = false
  let chaptersWithContent = 0

  const markContent = () => {
    if (h2Count === 0) hasPrefaceContent = true
    else currentH2HasContent = true
  }

  for (const rawLine of lines) {
    const trimmed = rawLine.trim()
    const fenceMatch = trimmed.match(/^(```+|~~~+)(.*)$/)
    if (fenceMatch) {
      if (!inFence) {
        inFence = true
        fenceChar = fenceMatch[1][0]
        fenceLen = fenceMatch[1].length
      } else if (
        fenceMatch[1][0] === fenceChar &&
        fenceMatch[1].length >= fenceLen &&
        fenceMatch[2].trim() === ''
      ) {
        inFence = false
        fenceChar = ''
        fenceLen = 0
      }
      continue
    }

    if (inFence) {
      if (trimmed) markContent()
      continue
    }

    if (!trimmed) continue
    if (/^(?:---|\*\*\*|___)$/.test(trimmed)) continue

    if (/^#[ \t]+\S/.test(trimmed) && !sawH1) {
      sawH1 = true
      continue
    }

    if (/^##[ \t]+\S/.test(trimmed)) {
      if (h2Count === 0 && hasPrefaceContent) {
        chaptersWithContent += 1
      } else if (h2Count > 0 && currentH2HasContent) {
        chaptersWithContent += 1
      }
      h2Count += 1
      currentH2HasContent = false
      continue
    }

    markContent()
  }

  if (h2Count > 0 && (currentH2HasContent || chaptersWithContent === 0)) {
    chaptersWithContent += 1
  }

  return Math.max(1, chaptersWithContent)
}

export async function createBookFromText({
  content,
  title,
  formatMode = 'auto',
  fallbackTitle = 'Untitled',
}: QuickTextBookInput): Promise<QuickTextBookResult> {
  if (!content.trim()) {
    throw new Error('Text content is empty')
  }

  const encoded = new TextEncoder().encode(content)
  if (encoded.byteLength > UPLOAD_CONFIG.MAX_SIZE) {
    throw new Error('File size too large')
  }

  const resolvedFormat = resolveQuickTextFormat(content, formatMode)
  const explicitTitle = title?.trim() ?? ''
  const baseTitle = explicitTitle || deriveQuickBookTitle(content, resolvedFormat, fallbackTitle)

  const hashPayload = `quick-text:v1:${resolvedFormat}:${explicitTitle}\n${content}`
  const hash = await sha256Hex(hashPayload)

  const mimeType = resolvedFormat === 'md' ? BOOK_MIME_TYPE.MD : BOOK_MIME_TYPE.TXT
  const buffer = Buffer.from(encoded)
  const book = await processBook(buffer, mimeType, baseTitle, hash)

  const originalBookTitle = book.title
  book.title = baseTitle
  book.metadata.title = baseTitle

  if (book.chapterList[0] && book.chapterList[0].title === originalBookTitle) {
    book.chapterList[0].title = baseTitle
    if (book.toc[0]) {
      book.toc[0].title = baseTitle
    }
  }

  return {
    book,
    resolvedFormat,
  }
}
