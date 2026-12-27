import { readFileSync } from 'node:fs'
import { computeStatsFromGray, type ImageInspector, type ImageProbeResult } from './imageQuality'

/** 无 Electron 环境下的兜底：只读取文件头解析宽高，无法计算清晰度（会转交管理员确认） */
function probeDimensionsOnly(filePath: string): ImageProbeResult {
  try {
    const buf = readFileSync(filePath)
    // PNG: IHDR 宽高位于 16..24 字节
    if (buf.length > 24 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
      return {
        width: buf.readUInt32BE(16),
        height: buf.readUInt32BE(20),
        meanLuma: null,
        blurScore: null,
        glareRatio: null,
        dhash: null
      }
    }
    // JPEG: 扫描 SOF0/SOF2 段读取宽高
    if (buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8) {
      let offset = 2
      while (offset + 9 < buf.length) {
        if (buf[offset] !== 0xff) break
        const marker = buf[offset + 1]
        const len = buf.readUInt16BE(offset + 2)
        if (marker >= 0xc0 && marker <= 0xc3) {
          return {
            width: buf.readUInt16BE(offset + 7),
            height: buf.readUInt16BE(offset + 5),
            meanLuma: null,
            blurScore: null,
            glareRatio: null,
            dhash: null
          }
        }
        offset += 2 + len
      }
    }
    // 其他格式（webp/bmp）在无 Electron 时无法解析
    return { width: 0, height: 0, meanLuma: null, blurScore: null, glareRatio: null, dhash: null }
  } catch {
    return { width: 0, height: 0, meanLuma: null, blurScore: null, glareRatio: null, dhash: null }
  }
}

/**
 * 默认图片检查器：Electron 环境使用 nativeImage 解码并计算清晰度/亮度/反光/差异哈希；
 * 纯 Node 环境（测试/脚本）退化为只解析宽高。测试可通过 createAppContext({ imageInspector }) 注入替身。
 */
export function createDefaultImageInspector(): ImageInspector {
  return {
    async probe(filePath: string): Promise<ImageProbeResult> {
      if (!process.versions.electron) return probeDimensionsOnly(filePath)
      const electron = await import('electron')
      let image = electron.nativeImage.createFromPath(filePath)
      if (image.isEmpty()) throw new Error('无法读取照片，请确认图片文件没有损坏')
      const original = image.getSize()
      if (original.width > 480) {
        image = image.resize({ width: 480 })
      }
      const { width, height } = image.getSize()
      if (width <= 0 || height <= 0) throw new Error('照片尺寸异常，无法读取')
      const bitmap = image.toBitmap() // BGRA
      const n = width * height
      const gray = new Float32Array(n)
      for (let i = 0; i < n; i++) {
        const b = bitmap[i * 4]
        const g = bitmap[i * 4 + 1]
        const r = bitmap[i * 4 + 2]
        gray[i] = 0.299 * r + 0.587 * g + 0.114 * b
      }
      const stats = computeStatsFromGray(gray, width, height)
      return {
        width: original.width,
        height: original.height,
        meanLuma: Math.round(stats.meanLuma * 10) / 10,
        blurScore: Math.round(stats.blurScore * 10) / 10,
        glareRatio: Math.round(stats.glareRatio * 1000) / 1000,
        dhash: stats.dhash
      }
    }
  }
}