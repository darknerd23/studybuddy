// 生成测试用样例教材（docx / pptx / epub / pdf），全部由脚本构造，无外部依赖二进制
// 用法：node scripts/make-fixtures.mjs
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import AdmZip from 'adm-zip'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const outDir = join(root, 'tests', 'fixtures')
mkdirSync(outDir, { recursive: true })

/* --------------------------------- DOCX --------------------------------- */

function esc(s) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function docxParagraph(text, styleId) {
  const pPr = styleId ? `<w:pPr><w:pStyle w:val="${styleId}"/></w:pPr>` : ''
  return `<w:p>${pPr}<w:r><w:t xml:space="preserve">${esc(text)}</w:t></w:r></w:p>`
}

function makeDocx() {
  const blocks = [
    ['第一单元 认识图形', 'Heading1'],
    ['长方形是指有四个角、对边相等的平面图形。正方形是特殊的长方形。'],
    ['1.1 认识长方形', 'Heading2'],
    ['长方形有两条长边和两条短边。用手指沿着边摸一摸，能感觉到它有四个直角。'],
    ['1.2 认识正方形', 'Heading2'],
    ['正方形的四条边都相等，四个角都是直角。正方形是特殊的长方形。'],
    ['第二单元 加减法', 'Heading1'],
    ['加法是指把两个数合并成一个数的运算。'],
    ['2.1 两位数加一位数', 'Heading2'],
    ['计算 24 + 3 时，先把个位上的数相加，4 + 3 = 7，所以结果是 27。']
  ]
  const body = blocks.map(([text, style]) => docxParagraph(text, style)).join('')
  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:body></w:document>`

  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
</Types>`

  const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`

  const docRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`

  const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:pPr><w:outlineLvl w:val="1"/></w:pPr></w:style>
</w:styles>`

  const zip = new AdmZip()
  zip.addFile('[Content_Types].xml', Buffer.from(contentTypes, 'utf8'))
  zip.addFile('_rels/.rels', Buffer.from(rootRels, 'utf8'))
  zip.addFile('word/document.xml', Buffer.from(documentXml, 'utf8'))
  zip.addFile('word/_rels/document.xml.rels', Buffer.from(docRels, 'utf8'))
  zip.addFile('word/styles.xml', Buffer.from(styles, 'utf8'))
  zip.writeZip(join(outDir, 'sample.docx'))
}

/* --------------------------------- PPTX --------------------------------- */

function pptSlide(title, paragraphs) {
  const bodyParas = paragraphs.map((t) => `<a:p><a:r><a:t>${esc(t)}</a:t></a:r></a:p>`).join('')
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
<p:cSld><p:spTree>
<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>
<p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>${esc(title)}</a:t></a:r></a:p></p:txBody></p:sp>
<p:sp><p:nvSpPr><p:cNvPr id="3" name="Content"/><p:cNvSpPr/><p:nvPr><p:ph idx="1"/></p:nvPr></p:nvSpPr><p:txBody><a:bodyPr/><a:lstStyle/>${bodyParas}</p:txBody></p:sp>
</p:spTree></p:cSld></p:sld>`
}

function makePptx() {
  const slides = [
    pptSlide('第一单元 分数的初步认识', [
      '把一个物体平均分成几份，每份就是它的几分之一。',
      '分数是指表示部分与整体关系的数。'
    ]),
    pptSlide('认识二分之一', [
      '把一个饼平均分成两份，每份是这个饼的二分之一。',
      '二分之一写作 1/2。'
    ]),
    pptSlide('认识四分之一', [
      '把一张纸平均分成四份，每份是这张纸的四分之一。',
      '四分之一写作 1/4。'
    ])
  ]
  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>
<Override PartName="/ppt/slides/slide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>
<Override PartName="/ppt/slides/slide2.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>
<Override PartName="/ppt/slides/slide3.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>
</Types>`
  const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>
</Relationships>`
  const presentation = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
<p:sldIdLst><p:sldId id="256" r:id="rId2"/><p:sldId id="257" r:id="rId3"/><p:sldId id="258" r:id="rId4"/></p:sldIdLst>
</p:presentation>`
  const presRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/>
<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide2.xml"/>
<Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide3.xml"/>
</Relationships>`
  const zip = new AdmZip()
  zip.addFile('[Content_Types].xml', Buffer.from(contentTypes, 'utf8'))
  zip.addFile('_rels/.rels', Buffer.from(rootRels, 'utf8'))
  zip.addFile('ppt/presentation.xml', Buffer.from(presentation, 'utf8'))
  zip.addFile('ppt/_rels/presentation.xml.rels', Buffer.from(presRels, 'utf8'))
  slides.forEach((xml, i) => zip.addFile(`ppt/slides/slide${i + 1}.xml`, Buffer.from(xml, 'utf8')))
  zip.writeZip(join(outDir, 'sample.pptx'))
}

/* --------------------------------- EPUB --------------------------------- */

function makeEpub() {
  const container = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
<rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>`
  const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="bookid">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>植物的生长</dc:title><dc:language>zh-CN</dc:language></metadata>
<manifest>
<item id="c1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
<item id="c2" href="ch2.xhtml" media-type="application/xhtml+xml"/>
</manifest>
<spine><itemref idref="c1"/><itemref idref="c2"/></spine>
</package>`
  const ch1 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>第一章 种子</title></head><body>
<h1>第一章 种子</h1>
<p>种子是指植物用来繁殖后代的器官。</p>
<p>种子里有胚，胚包括胚芽、胚轴、胚根和子叶。</p>
</body></html>`
  const ch2 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>第二章 发芽</title></head><body>
<h1>第二章 发芽</h1>
<p>发芽是指种子在适宜的温度、水分和空气条件下开始生长的过程。</p>
<p>种子发芽时，胚根先突破种皮向下生长，形成根。</p>
</body></html>`
  const zip = new AdmZip()
  zip.addFile('mimetype', Buffer.from('application/epub+zip', 'utf8'))
  zip.addFile('META-INF/container.xml', Buffer.from(container, 'utf8'))
  zip.addFile('OEBPS/content.opf', Buffer.from(opf, 'utf8'))
  zip.addFile('OEBPS/ch1.xhtml', Buffer.from(ch1, 'utf8'))
  zip.addFile('OEBPS/ch2.xhtml', Buffer.from(ch2, 'utf8'))
  zip.writeZip(join(outDir, 'sample.epub'))
}

/* ---------------------------------- PDF --------------------------------- */

function makePdf() {
  const pages = [
    [
      'Chapter 1 Numbers',
      '1.1 Counting',
      'Counting means finding how many objects there are.',
      '1.2 Addition',
      'Addition means putting two numbers together to find the total.'
    ],
    [
      'Chapter 2 Shapes',
      '2.1 Circles',
      'A circle is a round shape. It has no corners.',
      '2.2 Squares',
      'A square has four equal sides and four right angles.'
    ]
  ]
  const objects = []
  const fontObjNum = 4
  const pageObjNums = []
  // 1 catalog, 2 pages, 3.. pages & contents, last font
  const kids = []
  let nextNum = 5
  const pageObjects = []
  for (const lines of pages) {
    const pageNum = nextNum++
    const contentNum = nextNum++
    pageObjNums.push({ pageNum, contentNum })
    kids.push(`${pageNum} 0 R`)
    let stream = 'BT\n'
    let y = 720
    lines.forEach((line, idx) => {
      const size = idx === 0 ? 18 : 12
      stream += `/F1 ${size} Tf 1 0 0 1 72 ${y} Tm (${line.replace(/[()\\]/g, (m) => '\\' + m)}) Tj\n`
      y -= size === 18 ? 34 : 24
    })
    stream += 'ET'
    pageObjects.push(
      `${pageNum} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontObjNum} 0 R >> >> /Contents ${contentNum} 0 R >>\nendobj\n`
    )
    pageObjects.push(
      `${contentNum} 0 obj\n<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream\nendobj\n`
    )
  }
  // Build with fixed object numbering: 1 catalog, 2 pages, 4 font, 5+ pages/contents
  const header = '%PDF-1.4\n%\xE2\xE3\xCF\xD3\n'
  const parts = []
  parts.push({ num: 1, body: '<< /Type /Catalog /Pages 2 0 R >>' })
  parts.push({ num: 2, body: `<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${pages.length} >>` })
  parts.push({ num: fontObjNum, body: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>' })
  pageObjNums.forEach(({ pageNum, contentNum }, i) => {
    const lines = pages[i]
    let stream = 'BT\n'
    let y = 720
    lines.forEach((line, idx) => {
      const size = idx === 0 ? 18 : 12
      stream += `/F1 ${size} Tf 1 0 0 1 72 ${y} Tm (${line.replace(/[()\\]/g, (m) => '\\' + m)}) Tj\n`
      y -= size === 18 ? 34 : 24
    })
    stream += 'ET'
    parts.push({ num: pageNum, body: `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontObjNum} 0 R >> >> /Contents ${contentNum} 0 R >>` })
    parts.push({ num: contentNum, body: `<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream` })
  })
  parts.sort((a, b) => a.num - b.num)

  const chunks = [Buffer.from(header, 'latin1')]
  let offset = Buffer.byteLength(header, 'latin1')
  const offsets = new Map()
  for (const p of parts) {
    offsets.set(p.num, offset)
    const obj = Buffer.from(`${p.num} 0 obj\n${p.body}\nendobj\n`, 'latin1')
    chunks.push(obj)
    offset += obj.length
  }
  const maxNum = parts[parts.length - 1].num
  const xrefStart = offset
  let xref = `xref\n0 ${maxNum + 1}\n0000000000 65535 f \n`
  for (let n = 1; n <= maxNum; n++) {
    const off = offsets.get(n)
    if (off === undefined) xref += '0000000000 65535 f \n'
    else xref += `${String(off).padStart(10, '0')} 00000 n \n`
  }
  const trailer = `trailer\n<< /Size ${maxNum + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`
  chunks.push(Buffer.from(xref + trailer, 'latin1'))
  writeFileSync(join(outDir, 'sample.pdf'), Buffer.concat(chunks))
  void objects
  void pageObjects
  void pageObjNums
}

makeDocx()
makePptx()
makeEpub()
makePdf()
console.log('fixtures written to', outDir)