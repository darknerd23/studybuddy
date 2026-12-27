import { describe, expect, it } from 'vitest'
import {
  QUALITY_ADVICE,
  computeStatsFromGray,
  dhashDistance,
  evaluateQuality,
  type ImageProbeResult
} from '../../src/main/services/imageQuality'

function makeGray(width: number, height: number, fn: (x: number, y: number) => number): Float32Array {
  const arr = new Float32Array(width * height)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) arr[y * width + x] = fn(x, y)
  }
  return arr
}

const goodProbe: ImageProbeResult = {
  width: 1600,
  height: 1200,
  meanLuma: 150,
  blurScore: 220,
  glareRatio: 0.02,
  dhash: 'a5b6c7d8e9f0a1b2'
}

describe('照片质量评估', () => {
  it('纯色/平缓图像清晰度很低，随棋盘格纹理升高；亮度、反光与差异哈希计算正确', () => {
    const flat = computeStatsFromGray(makeGray(80, 60, () => 120), 80, 60)
    expect(flat.meanLuma).toBeCloseTo(120, 3)
    expect(flat.blurScore).toBeLessThan(1)
    expect(flat.glareRatio).toBe(0)
    expect(flat.dhash).toBe('0000000000000000')

    const sharp = computeStatsFromGray(makeGray(80, 60, (x, y) => ((x + y) % 2 === 0 ? 0 : 255)), 80, 60)
    expect(sharp.blurScore).toBeGreaterThan(1000)
    expect(sharp.dhash).not.toBe(flat.dhash)
    expect(dhashDistance(flat.dhash, sharp.dhash)).toBeGreaterThan(0)
    expect(dhashDistance(flat.dhash, flat.dhash)).toBe(0)

    const glare = computeStatsFromGray(
      makeGray(80, 60, (x) => (x < 24 ? 255 : 100)),
      80,
      60
    )
    expect(glare.glareRatio).toBeGreaterThan(0.25)
  })

  it('合格照片通过；模糊、过暗、过亮、反光、低分辨率分别给出对应问题与中文建议', () => {
    expect(evaluateQuality(goodProbe)).toMatchObject({ passed: true, issues: [], advice: null, score: 1 })

    const blurry = evaluateQuality({ ...goodProbe, blurScore: 5 })
    expect(blurry.passed).toBe(false)
    expect(blurry.issues).toContain('too_blurry')
    expect(blurry.advice).toBe(QUALITY_ADVICE.too_blurry)

    const dark = evaluateQuality({ ...goodProbe, meanLuma: 20 })
    expect(dark.issues).toContain('too_dark')
    expect(dark.advice).toBe(QUALITY_ADVICE.too_dark)

    const bright = evaluateQuality({ ...goodProbe, meanLuma: 240, glareRatio: 0.01 })
    expect(bright.issues).toContain('too_bright')

    const glare = evaluateQuality({ ...goodProbe, glareRatio: 0.3 })
    expect(glare.issues).toContain('glare')
    expect(glare.advice).toBe(QUALITY_ADVICE.glare)

    const low = evaluateQuality({ ...goodProbe, width: 320, height: 240 })
    expect(low.issues).toContain('low_resolution')
    expect(low.metrics.minSide).toBe(240)
    expect(low.score).toBeLessThan(1)
  })

  it('无法获取像素指标（纯 Node 兜底/未知格式）时不自动通过，转交家长确认', () => {
    const unknown = evaluateQuality({ width: 1200, height: 900, meanLuma: null, blurScore: null, glareRatio: null, dhash: null })
    expect(unknown.passed).toBe(false)
    expect(unknown.issues).toContain('unknown_quality')
    expect(unknown.advice).toBe(QUALITY_ADVICE.unknown_quality)
  })
})