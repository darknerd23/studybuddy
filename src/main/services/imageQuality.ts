export type QualityIssue = 'too_blurry' | 'too_dark' | 'too_bright' | 'glare' | 'low_resolution' | 'unknown_quality'

export interface ImageProbeResult {
  width: number
  height: number
  /** 平均亮度 0~255；无法获取像素时为 null */
  meanLuma: number | null
  /** 拉普拉斯方差（越大越清晰）；无法获取像素时为 null */
  blurScore: number | null
  /** 过曝/反光像素占比 0~1 */
  glareRatio: number | null
  /** 差异哈希（相似照片识别用） */
  dhash: string | null
}

export interface QualityMetrics extends ImageProbeResult {
  minSide: number
}

export interface QualityResult {
  passed: boolean
  issues: QualityIssue[]
  advice: string | null
  score: number
  metrics: QualityMetrics
}

export interface ImageInspector {
  probe(filePath: string): Promise<ImageProbeResult>
}

export const QUALITY_ADVICE: Record<QualityIssue, string> = {
  too_blurry: '照片有点模糊，请对焦后再拍，或把手机拿稳、离作业本稍近一点。',
  too_dark: '光线太暗了，请开灯或在明亮的地方重拍。',
  too_bright: '光线太强，请避开台灯直射或强光再拍。',
  glare: '画面有反光，稍微换个角度或避开反光再拍。',
  low_resolution: '照片分辨率偏低，请靠近一点拍摄，或调高相机清晰度。',
  unknown_quality: '未能自动判断照片清晰度，已转交管理员确认。'
}

/** 质量阈值（按缩小到 480px 宽后的图像统计，适合离线快速判断） */
export const QUALITY_THRESHOLDS = {
  minSide: 480,
  minMeanLuma: 45,
  maxMeanLuma: 225,
  maxGlareRatio: 0.18,
  minBlurScore: 35
} as const

/** 从灰度像素数组计算清晰度/亮度/反光/差异哈希等指标 */
export function computeStatsFromGray(
  gray: ArrayLike<number>,
  width: number,
  height: number
): { meanLuma: number; blurScore: number; glareRatio: number; dhash: string } {
  const n = width * height
  if (n <= 0) return { meanLuma: 0, blurScore: 0, glareRatio: 0, dhash: '0'.repeat(16) }
  let sum = 0
  let glare = 0
  for (let i = 0; i < n; i++) {
    const v = gray[i]
    sum += v
    if (v > 250) glare += 1
  }
  const meanLuma = sum / n
  const glareRatio = glare / n

  // 拉普拉斯方差：边缘越清晰方差越大，模糊照片方差很小
  let lapSum = 0
  let lapSqSum = 0
  let lapCount = 0
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const idx = y * width + x
      const lap = gray[idx - width] + gray[idx + width] + gray[idx - 1] + gray[idx + 1] - 4 * gray[idx]
      lapSum += lap
      lapSqSum += lap * lap
      lapCount += 1
    }
  }
  const lapMean = lapCount > 0 ? lapSum / lapCount : 0
  const blurScore = lapCount > 0 ? Math.max(0, lapSqSum / lapCount - lapMean * lapMean) : 0

  // 差异哈希：缩成 9x8 灰度比较相邻像素
  let hash = ''
  for (let y = 0; y < 8; y++) {
    const gy = Math.min(height - 1, Math.floor(((y + 0.5) * height) / 8))
    let bits = 0
    let prev = 0
    for (let x = 0; x < 9; x++) {
      const gx = Math.min(width - 1, Math.floor(((x + 0.5) * width) / 9))
      const v = gray[gy * width + gx]
      if (x > 0 && v > prev) bits |= 1 << (8 - x)
      prev = v
    }
    hash += bits.toString(16).padStart(2, '0')
  }
  return { meanLuma, blurScore, glareRatio, dhash: hash }
}

/** 根据采集到的图像指标判断质量是否足以进行 OCR，并给出可操作的重拍建议 */
export function evaluateQuality(probe: ImageProbeResult): QualityResult {
  const issues: QualityIssue[] = []
  const minSide = Math.min(probe.width, probe.height)
  if (probe.width > 0 && probe.height > 0 && minSide < QUALITY_THRESHOLDS.minSide) {
    issues.push('low_resolution')
  }
  if (probe.meanLuma === null || probe.blurScore === null) {
    issues.push('unknown_quality')
  } else {
    if (probe.meanLuma < QUALITY_THRESHOLDS.minMeanLuma) issues.push('too_dark')
    if (probe.meanLuma > QUALITY_THRESHOLDS.maxMeanLuma) issues.push('too_bright')
    if ((probe.glareRatio ?? 0) > QUALITY_THRESHOLDS.maxGlareRatio) issues.push('glare')
    if (probe.blurScore < QUALITY_THRESHOLDS.minBlurScore) issues.push('too_blurry')
  }
  const passed = issues.length === 0
  return {
    passed,
    issues,
    advice: issues.length > 0 ? QUALITY_ADVICE[issues[0]] : null,
    score: passed ? 1 : Math.max(0.1, Math.round((1 - issues.length * 0.25) * 100) / 100),
    metrics: { ...probe, minSide }
  }
}

/** 两个差异哈希的汉明距离（0~64），越小越相似 */
export function dhashDistance(a: string, b: string): number {
  if (!a || !b || a.length !== b.length) return 64
  let dist = 0
  for (let i = 0; i < a.length; i++) {
    const x = parseInt(a[i], 16) ^ parseInt(b[i], 16)
    let v = Number.isNaN(x) ? 15 : x
    while (v) {
      dist += v & 1
      v >>= 1
    }
  }
  return dist
}