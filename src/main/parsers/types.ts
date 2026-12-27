export interface RawParagraph {
  page: number | null
  text: string
}

export interface RawChapter {
  title: string
  level: number
  pageStart: number | null
  pageEnd: number | null
  paragraphs: RawParagraph[]
}

/** 各解析器统一输出的原始结构（页面文本用于检索，章节内含段落） */
export interface ParseOutput {
  pages: { page: number; text: string }[]
  chapters: RawChapter[]
  warnings: string[]
  usedOcr: boolean
}