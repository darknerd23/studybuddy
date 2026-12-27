import { describe, expect, it } from 'vitest'
import {
  assembleLinear,
  buildChunks,
  buildDoc,
  detectHeading,
  extractRuleKps,
  guessMeta,
  linkKpsToChunks,
  stripHeadingNumber
} from '../../src/main/parsers/structure'

describe('detectHeading 标题启发式识别', () => {
  it('识别常见中文章节标题', () => {
    expect(detectHeading('第一单元 认识图形')).toEqual({ level: 1 })
    expect(detectHeading('第3章 分数的意义')).toEqual({ level: 1 })
    expect(detectHeading('第二节 认识钟表')).toEqual({ level: 2 })
    expect(detectHeading('一、认识长方形')).toEqual({ level: 2 })
    expect(detectHeading('（一）数一数')).toEqual({ level: 3 })
    expect(detectHeading('1.1 认识长方形')).toEqual({ level: 2 })
    expect(detectHeading('1.2.3 拓展阅读')).toEqual({ level: 3 })
    expect(detectHeading('Chapter 1 Numbers')).toEqual({ level: 1 })
  })

  it('不把普通句子误判为标题', () => {
    expect(detectHeading('长方形是指有四个角、对边相等的平面图形。')).toBeNull()
    expect(detectHeading('1.1 计算 3 + 4 = 7')).toBeNull()
    expect(detectHeading('这是一段很长很长的正文内容，用来验证超过长度上限时不会被识别成标题，即使它没有标点符号也一样')).toBeNull()
    expect(detectHeading('')).toBeNull()
  })
})

describe('stripHeadingNumber', () => {
  it('去掉标题编号与括号', () => {
    expect(stripHeadingNumber('第一单元 认识图形')).toBe('认识图形')
    expect(stripHeadingNumber('一、认识钟表')).toBe('认识钟表')
    expect(stripHeadingNumber('1.2 认识正方形')).toBe('认识正方形')
    expect(stripHeadingNumber('【分数的意义】')).toBe('分数的意义')
    expect(stripHeadingNumber('（二）数一数')).toBe('数一数')
  })
})

describe('assembleLinear 线性文本切章节', () => {
  it('按标题切分章节，并保留正文段落', () => {
    const out = assembleLinear([
      { page: 1, text: '第一单元 认识图形' },
      { page: 1, text: '长方形有四个角。' },
      { page: 1, text: '1.1 认识长方形' },
      { page: 2, text: '长方形有两条长边。' }
    ])
    expect(out.chapters).toHaveLength(2)
    expect(out.chapters[0].title).toBe('第一单元 认识图形')
    expect(out.chapters[0].paragraphs).toHaveLength(1)
    expect(out.chapters[1].title).toBe('1.1 认识长方形')
    expect(out.chapters[1].pageStart).toBe(1)
    expect(out.chapters[1].pageEnd).toBe(2)
    expect(out.pages.map((p) => p.page)).toEqual([1, 2])
  })

  it('没有标题时整册作为一章“正文”', () => {
    const out = assembleLinear([
      { page: 1, text: '今天我们来学习加法。' },
      { page: 1, text: '把两个数合起来就是加法。' }
    ])
    expect(out.chapters).toHaveLength(1)
    expect(out.chapters[0].title).toBe('正文')
    expect(out.chapters[0].paragraphs).toHaveLength(2)
  })

  it('第一个标题之前的内容归入“前言”', () => {
    const out = assembleLinear([
      { page: 1, text: '本书供一年级使用。' },
      { page: 1, text: '第一单元 认识图形' },
      { page: 1, text: '长方形有四个角。' }
    ])
    expect(out.chapters.map((c) => c.title)).toEqual(['前言', '第一单元 认识图形'])
  })

  it('支持解析器显式指定标题级别', () => {
    const out = assembleLinear([
      { page: null, text: '认识图形', headingLevel: 1 },
      { page: null, text: '长方形有四个角' },
      { page: null, text: '认识长方形', headingLevel: 2 },
      { page: null, text: '长方形有两条长边' }
    ])
    expect(out.chapters.map((c) => [c.title, c.level])).toEqual([
      ['认识图形', 1],
      ['认识长方形', 2]
    ])
  })
})

describe('buildDoc / buildChunks / extractRuleKps', () => {
  const output = assembleLinear([
    { page: 1, text: '第一单元 认识图形' },
    { page: 1, text: '长方形是指有四个角、对边相等的平面图形。正方形是特殊的长方形。' },
    { page: 1, text: '1.1 认识长方形' },
    { page: 1, text: '长方形有两条长边和两条短边。' },
    { page: 2, text: '第二单元 加减法' },
    { page: 2, text: '【进位加法】计算时个位满十要向十位进一。' }
  ])

  it('建立章节父子关系与全局段落编号', () => {
    const doc = buildDoc(output)
    expect(doc.chapters).toHaveLength(3)
    expect(doc.chapters[0].parentKey).toBeNull()
    expect(doc.chapters[1].parentKey).toBe('c0')
    expect(doc.paragraphCount).toBe(3)
    // 段落编号连续
    const indexes = doc.chapters.flatMap((c) => c.paragraphs.map((p) => p.index))
    expect(indexes).toEqual([1, 2, 3])
  })

  it('按长度阈值合并段落生成文本块', () => {
    const doc = buildDoc(output)
    const chunks = buildChunks(doc, 60)
    expect(chunks.length).toBeGreaterThanOrEqual(3)
    expect(chunks[0].content).toContain('长方形是指')
    expect(chunks[0].paragraph).toBe(1)
  })

  it('从定义句、小节标题与【】标记中提取知识点并去重', () => {
    const doc = buildDoc(output)
    const kps = extractRuleKps(doc)
    const names = kps.map((k) => k.name)
    expect(names).toContain('长方形')
    expect(names).toContain('认识长方形')
    expect(names).toContain('进位加法')
    const chang = kps.find((k) => k.name === '长方形')!
    expect(chang.paragraph).toBe(1)
    expect(chang.chapterTitle).toBe('第一单元 认识图形')
    expect(chang.quote).toContain('长方形是指')
    expect(chang.origin).toBe('textbook')
    // 同名知识点不重复
    expect(names.filter((n) => n === '长方形')).toHaveLength(1)
  })

  it('没有定义句时用章节标题兜底，再没有则给出“本册内容”', () => {
    const doc = buildDoc(assembleLinear([
      { page: 1, text: '第一单元 认识图形' },
      { page: 1, text: '长方形有四个角。' }
    ]))
    const kps = extractRuleKps(doc)
    expect(kps.length).toBeGreaterThan(0)
    expect(kps[0].name).toBe('认识图形')

    const doc2 = buildDoc(assembleLinear([{ page: 1, text: '没有任何标题的一段正文内容。' }]))
    const kps2 = extractRuleKps(doc2)
    expect(kps2).toHaveLength(1)
    expect(kps2[0].name).toBe('本册内容')
  })

  it('知识点可以按段落范围关联到文本块', () => {
    const doc = buildDoc(output)
    const chunks = buildChunks(doc, 30)
    const kps = extractRuleKps(doc)
    const linked = linkKpsToChunks(kps, chunks)
    expect(linked).toHaveLength(chunks.length)
    const allLinked = new Set(linked.flat())
    expect(allLinked.size).toBeGreaterThan(0)
  })
})

describe('guessMeta 学科年级猜测', () => {
  it('从文件名或标题猜测学科和年级', () => {
    expect(guessMeta('一年级数学上册', 'a.pdf')).toEqual({ subject: 'math', grade: 1 })
    expect(guessMeta('语文 三年级下册', 'b.docx')).toEqual({ subject: 'chinese', grade: 3 })
    expect(guessMeta('English Book', '英语四年级.pdf')).toEqual({ subject: 'english', grade: 4 })
    expect(guessMeta('随便什么名字', 'x.epub')).toEqual({ subject: null, grade: null })
  })
})