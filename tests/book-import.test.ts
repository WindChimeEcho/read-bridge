import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { strToU8, zipSync } from 'fflate'
import { initEpubBook } from '../services/Epub'
import { initMDBook } from '../services/MD'
import { handleFileUpload } from '../services/ServerUpload'
import {
  createBookFromText,
  deriveQuickBookTitle,
  detectQuickTextFormat,
  estimateQuickTextChapters,
} from '../services/TextBookImport'
import { initTXTBook } from '../services/TXT'
import { paragraphsToLines, splitIntoSentences } from '../services/SentenceService'

const fixture = (name: string) => readFileSync(new URL(`./fixtures/books/${name}`, import.meta.url))

describe('book import', () => {
  it('keeps Markdown blocks in source order and preserves the preface', () => {
    const book = initMDBook(fixture('markdown-block-order.md'), 'fallback title')

    expect(book.metadata.title).toBe('Fixture Book')
    expect(book.chapterList).toEqual([
      {
        title: 'Fixture Book',
        paragraphs: ['Preface paragraph before the first chapter.', 'Preface list item'],
      },
      {
        title: 'Chapter One',
        paragraphs: [
          'First paragraph.',
          'A quotation between paragraphs.',
          'Second paragraph.',
          'First chapter item',
          'Second chapter item',
        ],
      },
      {
        title: 'Chapter Two',
        paragraphs: ['Final paragraph without extra markup.'],
      },
    ])
  })

  it('resolves EPUB resources relative to the package document and keeps untitled chapters', () => {
    const archive = zipSync({
      mimetype: strToU8('application/epub+zip'),
      'META-INF/container.xml': new Uint8Array(fixture('epub-nested/META-INF/container.xml')),
      'EPUB/package/content.opf': new Uint8Array(fixture('epub-nested/EPUB/package/content.opf')),
      'EPUB/text/chapter-1.xhtml': new Uint8Array(fixture('epub-nested/EPUB/text/chapter-1.xhtml')),
    })

    const book = initEpubBook(Buffer.from(archive))

    expect(book.metadata.title).toBe('Nested EPUB Fixture')
    expect(book.chapterList).toEqual([{
      title: 'Chapter 1',
      paragraphs: [
        'This chapter deliberately has no heading.',
        'Its text must still be imported.',
      ],
    }])
  })

  it('detects UTF-16 text files from their byte-order mark', () => {
    const utf16 = Buffer.concat([
      Buffer.from([0xff, 0xfe]),
      Buffer.from('First line\nSecond line', 'utf16le'),
    ])

    expect(initTXTBook(utf16, 'UTF-16').chapterList[0].paragraphs).toEqual([
      'First line',
      'Second line',
    ])
  })

  it('strips UTF-8 BOM from Markdown files before parsing H1 title', () => {
    const bomMarkdown = Buffer.concat([
      Buffer.from([0xef, 0xbb, 0xbf]),
      Buffer.from('# Fixture Book\n\n## Chapter One\n\nHello world.', 'utf-8'),
    ])

    const book = initMDBook(bomMarkdown, 'fallback')
    expect(book.metadata.title).toBe('Fixture Book')
    expect(book.chapterList).toEqual([
      {
        title: 'Chapter One',
        paragraphs: ['Hello world.'],
      },
    ])
  })

  it('extracts EPUB chapters and cover image while skipping interior media assets', () => {
    const coverBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])
    const opfWithCover = `<?xml version="1.0" encoding="UTF-8"?>
<package version="3.0" xmlns="http://www.idpf.org/2007/opf" unique-identifier="book-id">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="book-id">readbridge-cover-fixture</dc:identifier>
    <dc:title>EPUB With Assets</dc:title>
    <dc:language>en</dc:language>
  </metadata>
  <manifest>
    <item id="cover" href="../images/cover.png" media-type="image/png" properties="cover-image" />
    <item id="interior-img" href="../images/interior.jpg" media-type="image/jpeg" />
    <item id="font" href="../fonts/book.woff2" media-type="font/woff2" />
    <item id="chapter-1" href="../text/chapter-1.xhtml" media-type="application/xhtml+xml" />
  </manifest>
  <spine>
    <itemref idref="chapter-1" />
  </spine>
</package>`

    const archive = zipSync({
      mimetype: strToU8('application/epub+zip'),
      'META-INF/container.xml': new Uint8Array(fixture('epub-nested/META-INF/container.xml')),
      'EPUB/package/content.opf': strToU8(opfWithCover),
      'EPUB/text/chapter-1.xhtml': new Uint8Array(fixture('epub-nested/EPUB/text/chapter-1.xhtml')),
      'EPUB/images/cover.png': coverBytes,
      'EPUB/images/interior.jpg': new Uint8Array([0xff, 0xd8, 0xff, 0xe0]),
      'EPUB/fonts/book.woff2': new Uint8Array([0x77, 0x4f, 0x46, 0x32]),
    })

    const book = initEpubBook(Buffer.from(archive))
    expect(book.metadata.title).toBe('EPUB With Assets')
    expect(book.metadata.cover).toEqual({
      data: Buffer.from(coverBytes).toString('base64'),
      mediaType: 'image/png',
    })
    expect(book.chapterList).toHaveLength(1)
  })

  it('imports an EPUB File with empty iOS MIME type and rejects 0-byte files', async () => {
    const archive = zipSync({
      mimetype: strToU8('application/epub+zip'),
      'META-INF/container.xml': new Uint8Array(fixture('epub-nested/META-INF/container.xml')),
      'EPUB/package/content.opf': new Uint8Array(fixture('epub-nested/EPUB/package/content.opf')),
      'EPUB/text/chapter-1.xhtml': new Uint8Array(fixture('epub-nested/EPUB/text/chapter-1.xhtml')),
    })

    const iosFile = new File([new Uint8Array(archive)], 'nested.epub', { type: '' })
    const imported = await handleFileUpload(iosFile)
    expect(imported.title).toBe('Nested EPUB Fixture')
    expect(imported.chapterList).toHaveLength(1)

    const emptyFile = new File([], 'placeholder.epub', { type: '' })
    await expect(handleFileUpload(emptyFile)).rejects.toThrow(/empty/i)
  })
})

describe('sentence segmentation', () => {
  it('preserves a Chinese tail without terminal punctuation', () => {
    expect(splitIntoSentences('这是第一句。这里是没有句末标点的尾句', 'zh')).toEqual([
      '这是第一句。',
      '这里是没有句末标点的尾句',
    ])
  })

  it('does not split common English abbreviations', () => {
    expect(splitIntoSentences('Dr. Smith arrived at 3 p.m. He brought a book without a final period', 'en')).toEqual([
      'Dr. Smith arrived at 3 p.m.',
      'He brought a book without a final period',
    ])
  })

  it('keeps an empty line between source paragraphs', () => {
    expect(paragraphsToLines(['First. Second.', 'Third.'], 'en')).toEqual([
      'First.',
      'Second.',
      '',
      'Third.',
      '',
    ])
  })
})

describe('quick paste text book import', () => {
  it('auto-detects Markdown vs plain text reliably', () => {
    expect(detectQuickTextFormat('Just a plain paragraph.\nAnother line of prose.')).toBe('txt')
    expect(detectQuickTextFormat('Single **bold** phrase in a casual note.')).toBe('txt')
    expect(detectQuickTextFormat('# Heading\n\nBody text')).toBe('md')
    expect(detectQuickTextFormat('## Chapter 1\n\nSome text')).toBe('md')
    expect(detectQuickTextFormat('```ts\nconst x = 1\n```')).toBe('md')
    expect(detectQuickTextFormat('| Name | Role |\n| --- | --- |\n| Alice | Dev |')).toBe('md')
    expect(detectQuickTextFormat('- item one\n- item two\n\n> quoted note')).toBe('md')
  })

  it('derives sensible titles from H1, first line, or fallback and ignores fenced comments', () => {
    expect(deriveQuickBookTitle('# **Deep** Reading Notes\n\nIntro', 'md', 'Fallback')).toBe('Deep Reading Notes')
    expect(deriveQuickBookTitle('\n\n> A quick pasted note\nSecond line', 'txt', 'Fallback')).toBe('A quick pasted note')
    expect(deriveQuickBookTitle('---\n```', 'md', 'Pasted Note 2026-12-17')).toBe('Pasted Note 2026-12-17')
    const fencedCommentMd = '```python\n# not a heading\nprint("hi")\n```\n\nActual first line'
    expect(deriveQuickBookTitle(fencedCommentMd, 'md', 'Fallback')).toBe('Actual first line')
    const longLine = 'A'.repeat(55)
    expect(deriveQuickBookTitle(longLine, 'txt', 'Fallback')).toBe(`${'A'.repeat(40)}…`)
  })

  it('estimates Markdown chapters accurately and ignores headings inside fenced code blocks', () => {
    const mdWithPreface = '# Book\n\nIntro paragraph.\n\n## Part 1\n\nText 1\n\n## Part 2\n\nText 2'
    expect(estimateQuickTextChapters(mdWithPreface, 'md')).toBe(3)

    const mdWithFencedH2 = '# Book\n\n## Part 1\n\n```md\n## Not a chapter\n```\n\nBody'
    expect(estimateQuickTextChapters(mdWithFencedH2, 'md')).toBe(1)

    const mdWithEmptyFenceAndHr = '# Book\n\n---\n\n```\n```\n\n## Part 1\n\nBody'
    expect(estimateQuickTextChapters(mdWithEmptyFenceAndHr, 'md')).toBe(1)

    expect(estimateQuickTextChapters('Line 1\nLine 2', 'txt')).toBe(1)
    expect(estimateQuickTextChapters('   ', 'txt')).toBe(0)
  })

  it('creates books from pasted text with auto detection, cleaned/truncated H1, manual override, and custom titles', async () => {
    const mdSource = '# **AI** Summary\n\n## Section A\n\nFirst paragraph.\n\n## Section B\n\nSecond paragraph.'
    const autoResult = await createBookFromText({
      content: mdSource,
      formatMode: 'auto',
      fallbackTitle: 'Fallback',
    })
    expect(autoResult.resolvedFormat).toBe('md')
    expect(autoResult.book.title).toBe('AI Summary')
    expect(autoResult.book.metadata.title).toBe('AI Summary')
    expect(autoResult.book.chapterList).toHaveLength(2)

    const longH1Source = `# ${'LongTitle'.repeat(10)}\n\nBody text.`
    const longH1Result = await createBookFromText({
      content: longH1Source,
      formatMode: 'md',
      fallbackTitle: 'Fallback',
    })
    expect(longH1Result.book.title.length).toBe(61)
    expect(longH1Result.book.title.endsWith('…')).toBe(true)
    expect(longH1Result.book.chapterList[0].title).toBe(longH1Result.book.title)

    const fencedFirstSource = '```python\n# python comment\nprint(1)\n```\n\nReal paragraph'
    const fencedFirstResult = await createBookFromText({
      content: fencedFirstSource,
      formatMode: 'md',
      fallbackTitle: 'Fallback',
    })
    expect(fencedFirstResult.book.title).toBe('Real paragraph')

    const customTitleResult = await createBookFromText({
      content: mdSource,
      title: 'My Custom Study Note',
      formatMode: 'md',
      fallbackTitle: 'Fallback',
    })
    expect(customTitleResult.book.title).toBe('My Custom Study Note')
    expect(customTitleResult.book.metadata.title).toBe('My Custom Study Note')
    expect(customTitleResult.book.fileHash).not.toBe(autoResult.book.fileHash)

    const forcedTxtResult = await createBookFromText({
      content: mdSource,
      formatMode: 'txt',
      fallbackTitle: 'Fallback',
    })
    expect(forcedTxtResult.resolvedFormat).toBe('txt')
    expect(forcedTxtResult.book.chapterList).toHaveLength(1)
    expect(forcedTxtResult.book.fileHash).not.toBe(autoResult.book.fileHash)

    await expect(
      createBookFromText({ content: '   \n\t  ', formatMode: 'auto' }),
    ).rejects.toThrow(/empty/i)
  })
})
