import type { CauseCode, MasteryLevel, QuestionType } from '@shared/enums'
import { CAUSE_LABEL } from '@shared/enums'
import { masteryLevel } from '../repositories/learningRepo'
import { normalizeForCompare, sha256Text } from '../util/helpers'

/* ------------------------------ 文本与答案归一化 ------------------------------ */

/** 全角转半角，供需要保留运算符的答案比对使用 */
export function toHalfWidth(input: string): string {
  return input.replace(/[\uff01-\uff5e]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0)).replace(/\u3000/g, ' ')
}

/** 答案归一化：去空白与标点、全角转半角、小写（保留数学运算符与小数点） */
export function normalizeAnswer(input: string): string {
  return toHalfWidth(String(input ?? ''))
    .toLowerCase()
    .replace(/[，。、；：！？“”‘’（）《》【】,!?;:'"()\s\u3000]+/g, '')
    .replace(/^[a-z]+[：:]/, '')
    .trim()
}

function isPureNumber(s: string): boolean {
  return /^-?\d+(\.\d+)?$/.test(s)
}

function numbersEqual(a: string, b: string): boolean {
  if (!isPureNumber(a) || !isPureNumber(b)) return false
  return Math.abs(Number(a) - Number(b)) < 1e-9
}

/** 判断两个答案文本是否等价（支持“答案1|答案2”多个可接受答案） */
export function answersMatch(expected: string, actual: string): boolean {
  const exp = String(expected ?? '').trim()
  const act = String(actual ?? '').trim()
  if (!act) return false
  const alternatives = exp
    .split(/[|｜]/)
    .map((s) => s.trim())
    .filter(Boolean)
  const candidates = alternatives.length > 0 ? alternatives : [exp]
  for (const candidate of candidates) {
    const e = normalizeAnswer(candidate)
    const a = normalizeAnswer(act)
    if (!e) continue
    if (e === a) return true
    if (numbersEqual(e, a)) return true
    // 期望是纯数字时允许学生带上单位（如 “27 个”）
    if (isPureNumber(e)) {
      const m = /^(-?\d+(?:\.\d+)?)/.exec(a)
      if (m && numbersEqual(e, m[1])) return true
    }
  }
  return false
}

/* --------------------------------- 选择题 --------------------------------- */

const OPTION_LETTERS = ['A', 'B', 'C', 'D', 'E', 'F']

function parseLetterIndex(value: string): number | null {
  const v = value.trim().toUpperCase()
  if (/^[A-F]$/.test(v)) return OPTION_LETTERS.indexOf(v)
  return null
}

/** 把选择题答案解析成规范形式：单选/判断返回选项文本，多选返回字母集合 */
export function canonicalChoiceAnswer(
  type: 'single_choice' | 'multi_choice' | 'true_false',
  answer: string,
  options: string[] | null
): string {
  const raw = String(answer ?? '').trim()
  if (type === 'true_false') {
    if (/^(对|正确|√|是|true|t)$/i.test(raw)) return '正确'
    if (/^(错|错误|×|x|否|false|f)$/i.test(raw)) return '错误'
    return raw
  }
  if (type === 'single_choice') {
    const idx = parseLetterIndex(raw)
    if (idx !== null && options && options[idx]) return options[idx]
    return raw
  }
  // 多选：统一成升序字母
  const letters: string[] = []
  for (const part of raw.split(/[,，、;；\s]+/).filter(Boolean)) {
    const idx = parseLetterIndex(part)
    if (idx !== null) {
      letters.push(OPTION_LETTERS[idx])
      continue
    }
    // 允许直接给出选项文本
    if (options) {
      const oi = options.findIndex((o) => normalizeAnswer(o) === normalizeAnswer(part))
      if (oi >= 0) letters.push(OPTION_LETTERS[oi])
    }
  }
  return [...new Set(letters)].sort().join(',')
}

/* ------------------------------ 简答题关键词评分 ------------------------------ */

function bigrams(text: string): string[] {
  const t = normalizeForCompare(text)
  const out: string[] = []
  if (t.length <= 2) return t ? [t] : []
  for (let i = 0; i < t.length - 1; i++) out.push(t.slice(i, i + 2))
  return out
}

/** 简答题按要点/字符二元组覆盖率给分（0~1），可解释、离线可用 */
export function shortAnswerScore(expected: string, actual: string): number {
  const actualNorm = normalizeForCompare(actual)
  if (!actualNorm) return 0
  const points = String(expected ?? '')
    .split(/[|｜；;]/)
    .map((s) => s.trim())
    .filter(Boolean)
  const keyPoints = points.length > 0 ? points : [String(expected ?? '')]
  let matched = 0
  for (const point of keyPoints) {
    const pNorm = normalizeForCompare(point)
    if (!pNorm) {
      matched += 1
      continue
    }
    if (actualNorm.includes(pNorm)) {
      matched += 1
      continue
    }
    const grams = bigrams(point)
    if (grams.length === 0) continue
    const hit = grams.filter((g) => actualNorm.includes(g)).length
    if (hit / grams.length >= 0.6) matched += 0.8
    else if (hit / grams.length >= 0.4) matched += 0.5
  }
  return Math.max(0, Math.min(1, matched / keyPoints.length))
}

/* --------------------------------- 判分入口 --------------------------------- */

export interface GradableQuestion {
  type: QuestionType
  answer: string
  options: string[] | null
}

export interface GradeResult {
  isCorrect: boolean
  score: number
  confidence: number
  gradedBy: 'rule'
}

export function gradeAnswer(question: GradableQuestion, rawAnswer: string): GradeResult {
  const actual = String(rawAnswer ?? '').trim()
  if (!actual) return { isCorrect: false, score: 0, confidence: 1, gradedBy: 'rule' }

  switch (question.type) {
    case 'single_choice':
    case 'true_false':
    case 'multi_choice': {
      const expected = canonicalChoiceAnswer(question.type, question.answer, question.options)
      const got = canonicalChoiceAnswer(question.type, actual, question.options)
      const isCorrect = !!expected && !!got && normalizeAnswer(expected) === normalizeAnswer(got)
      return { isCorrect, score: isCorrect ? 1 : 0, confidence: 1, gradedBy: 'rule' }
    }
    case 'fill_blank': {
      const isCorrect = answersMatch(question.answer, actual)
      return { isCorrect, score: isCorrect ? 1 : 0, confidence: 1, gradedBy: 'rule' }
    }
    case 'short_answer': {
      const score = Math.round(shortAnswerScore(question.answer, actual) * 100) / 100
      const isCorrect = score >= 0.6
      return { isCorrect, score, confidence: score, gradedBy: 'rule' }
    }
    default:
      return { isCorrect: false, score: 0, confidence: 0, gradedBy: 'rule' }
  }
}

/* --------------------------------- 错因推断 --------------------------------- */

export interface CauseInference {
  code: CauseCode
  rationale: string
}

const CAUSE_RATIONALE: Record<CauseCode, string> = {
  concept_unclear: '可能是对知识点的理解还不够牢固，回看教材原文再练一练吧',
  misread: '可能是没有看清题目要求或漏掉了关键条件，下次先慢慢读一遍题目',
  calculation: '思路可能对了，只是计算过程出了小差错，检查一下每一步计算吧',
  method_missing: '可能是还没找到解题的方法或步骤，看看分步提示会很有帮助',
  careless: '可能是会做的题在书写或细节上疏忽了，慢一点、写清楚就好',
  transfer_fail: '原题可能已经会了，换个问法还需要再适应一下，多做几道同类题吧'
}

export function causeRationale(code: CauseCode): string {
  return CAUSE_RATIONALE[code] ?? '一起看看这道题的提示，再试一次吧'
}

export function causeName(code: CauseCode): string {
  return CAUSE_LABEL[code] ?? code
}

export function inferCause(input: {
  question: GradableQuestion
  actualAnswer: string
  grade: GradeResult
  hintCount: number
}): CauseInference {
  const actual = input.actualAnswer.trim()
  if (!actual) {
    return { code: 'method_missing', rationale: '还没有作答，可能是不确定用什么方法，先看看提示再试一次吧' }
  }
  if (input.hintCount > 0) {
    return { code: 'method_missing', rationale: CAUSE_RATIONALE.method_missing }
  }
  if (input.question.type === 'short_answer' && input.grade.score > 0) {
    return { code: 'concept_unclear', rationale: CAUSE_RATIONALE.concept_unclear }
  }
  if (input.question.type === 'fill_blank') {
    const exp = normalizeAnswer(input.question.answer)
    const act = normalizeAnswer(actual)
    if (isPureNumber(exp) || /^\d/.test(act)) {
      return { code: 'calculation', rationale: CAUSE_RATIONALE.calculation }
    }
  }
  if (input.question.type === 'single_choice' || input.question.type === 'multi_choice' || input.question.type === 'true_false') {
    return { code: 'concept_unclear', rationale: CAUSE_RATIONALE.concept_unclear }
  }
  return { code: 'concept_unclear', rationale: CAUSE_RATIONALE.concept_unclear }
}

/* ------------------------------ 内容哈希与去重键 ------------------------------ */

export function questionContentHash(input: { type: string; stem: string; answer: string }): string {
  return sha256Text(`${input.type}|${normalizeForCompare(input.stem)}|${normalizeForCompare(input.answer)}`)
}

export function mistakeStemHash(stem: string): string {
  // 忽略空白、标点与大小写差异，避免“同一道题换个标点”被当成新错题
  return sha256Text(normalizeAnswer(stem))
}

/** 错题去重合并键：同一知识点下题干归一化后相同即视为同一道错题 */
export function mistakeDedupeKey(kpId: string, stem: string): string {
  return sha256Text(`${kpId}|${mistakeStemHash(stem)}`)
}

/* ------------------------------- 掌握度更新 ------------------------------- */

export interface MasteryState {
  mastery: number
  accuracy: number
  practiceCount: number
  correctCount: number
  hintCount: number
  avgTimeSec: number
  lastPracticedAt: string | null
  errorDistribution: Record<string, number>
}

function clamp01(n: number): number {
  return Math.max(0, Math.min(1, n))
}

/**
 * EWMA 掌握度更新：答得越好、提示越少，掌握度提升越明显。
 * 首次练习权重更高（快速脱离“未练习”），之后逐步稳定。
 */
export function applyMasteryUpdate(
  prev: MasteryState | null,
  input: { score: number; isCorrect: boolean; hintCount: number; timeSec: number; causeCode: CauseCode | null; now: string }
): { next: MasteryState; delta: number; level: MasteryLevel } {
  const before: MasteryState =
    prev ?? {
      mastery: 0.3,
      accuracy: 0,
      practiceCount: 0,
      correctCount: 0,
      hintCount: 0,
      avgTimeSec: 0,
      lastPracticedAt: null,
      errorDistribution: {}
    }
  const alpha = before.practiceCount === 0 ? 0.5 : input.hintCount > 0 ? 0.22 : 0.35
  const score = clamp01(input.score)
  const mastery = Math.round(clamp01(before.mastery + alpha * (score - before.mastery)) * 1000) / 1000
  const practiceCount = before.practiceCount + 1
  const correctCount = before.correctCount + (input.isCorrect ? 1 : 0)
  const totalTime = before.avgTimeSec * before.practiceCount + Math.max(0, input.timeSec)
  const avgTimeSec = Math.round((totalTime / practiceCount) * 10) / 10
  const errorDistribution = { ...before.errorDistribution }
  if (!input.isCorrect && input.causeCode) {
    errorDistribution[input.causeCode] = (errorDistribution[input.causeCode] ?? 0) + 1
  }
  const next: MasteryState = {
    mastery,
    accuracy: Math.round((correctCount / practiceCount) * 1000) / 1000,
    practiceCount,
    correctCount,
    hintCount: before.hintCount + Math.max(0, input.hintCount),
    avgTimeSec,
    lastPracticedAt: input.now,
    errorDistribution
  }
  return {
    next,
    delta: Math.round((mastery - before.mastery) * 1000) / 1000,
    level: masteryLevel({ practiceCount, mastery })
  }
}

/* --------------------------------- 正向反馈 --------------------------------- */

export function encouragementFor(input: { isCorrect: boolean; score: number; level: MasteryLevel }): string {
  if (input.isCorrect) {
    const pool = ['太棒了，这道题答对啦！', '真厉害，又掌握了一个小知识！', '思路很清晰，继续保持哦！', '答对啦，给自己鼓个掌！']
    return pool[Math.abs(Math.round(input.score * 100)) % pool.length]
  }
  if (input.score >= 0.4) {
    return '已经答对一部分啦，离正确答案很近了，看完解析再试一次吧！'
  }
  const pool = ['没关系，错题是进步的台阶，一起看看解析吧！', '再想一想，看看提示会找到思路的。', '这道题有点小难度，弄懂它你就更厉害了！']
  return pool[Math.abs(input.level.length) % pool.length]
}