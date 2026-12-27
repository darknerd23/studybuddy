import { describe, expect, it } from 'vitest'
import {
  answersMatch,
  applyMasteryUpdate,
  canonicalChoiceAnswer,
  gradeAnswer,
  inferCause,
  shortAnswerScore,
  mistakeDedupeKey
} from '../../src/main/services/grading'

describe('答案归一化与判分', () => {
  it('填空题支持全角/空格/多答案/数字单位', () => {
    expect(answersMatch('27', ' 27 ')).toBe(true)
    expect(answersMatch('27', '２７')).toBe(true)
    expect(answersMatch('27', '27个')).toBe(true)
    expect(answersMatch('3.5', '3.50')).toBe(true)
    expect(answersMatch('长方形|矩形', '矩形')).toBe(true)
    expect(answersMatch('长方形', '正方形')).toBe(false)
  })

  it('单选题答案支持选项文本或字母', () => {
    const opts = ['甲选项内容', '乙选项内容', '丙选项内容', '丁选项内容']
    expect(canonicalChoiceAnswer('single_choice', 'B', opts)).toBe('乙选项内容')
    expect(canonicalChoiceAnswer('single_choice', '乙选项内容', opts)).toBe('乙选项内容')
    const g1 = gradeAnswer({ type: 'single_choice', answer: '乙选项内容', options: opts }, 'B')
    expect(g1.isCorrect).toBe(true)
    const g2 = gradeAnswer({ type: 'single_choice', answer: '乙选项内容', options: opts }, '甲选项内容')
    expect(g2.isCorrect).toBe(false)
  })

  it('多选题顺序无关', () => {
    const opts = ['A项', 'B项', 'C项', 'D项']
    expect(gradeAnswer({ type: 'multi_choice', answer: 'A,C', options: opts }, 'C,A').isCorrect).toBe(true)
    expect(gradeAnswer({ type: 'multi_choice', answer: 'A,C', options: opts }, 'A').isCorrect).toBe(false)
  })

  it('判断题支持 对/错/√/× 等同义写法', () => {
    expect(gradeAnswer({ type: 'true_false', answer: '正确', options: null }, '对').isCorrect).toBe(true)
    expect(gradeAnswer({ type: 'true_false', answer: '错误', options: null }, '×').isCorrect).toBe(true)
    expect(gradeAnswer({ type: 'true_false', answer: '错误', options: null }, '正确').isCorrect).toBe(false)
  })

  it('简答题按要点覆盖度评分，部分答对给部分分', () => {
    const full = '有四个角|对边相等'
    expect(shortAnswerScore(full, '长方形有四个角，而且对边相等')).toBe(1)
    const partial = shortAnswerScore(full, '它有四个角')
    expect(partial).toBeGreaterThan(0)
    expect(partial).toBeLessThan(1)
    const g = gradeAnswer({ type: 'short_answer', answer: full, options: null }, '有四个角')
    expect(g.score).toBe(0.5)
    expect(g.isCorrect).toBe(false) // 覆盖 2 个要点中的 1 个（50%）未达 60% 及格线
  })

  it('空答案直接判错，不抛异常', () => {
    const g = gradeAnswer({ type: 'fill_blank', answer: '27', options: null }, '   ')
    expect(g).toMatchObject({ isCorrect: false, score: 0 })
  })
})

describe('错因推断', () => {
  const q = { type: 'single_choice' as const, answer: '甲', options: ['甲', '乙'] }
  it('未作答归因为方法不会并给出温和说明', () => {
    const grade = gradeAnswer(q, '')
    const cause = inferCause({ question: q, actualAnswer: '', grade, hintCount: 0 })
    expect(cause.code).toBe('method_missing')
    expect(cause.rationale.length).toBeGreaterThan(4)
  })

  it('看了提示仍错归因为方法不会；填空题数字算错归因为计算错误', () => {
    const wrong = gradeAnswer(q, '乙')
    expect(inferCause({ question: q, actualAnswer: '乙', grade: wrong, hintCount: 1 }).code).toBe('method_missing')
    const fillQ = { type: 'fill_blank' as const, answer: '27', options: null }
    const fillWrong = gradeAnswer(fillQ, '28')
    expect(inferCause({ question: fillQ, actualAnswer: '28', grade: fillWrong, hintCount: 0 }).code).toBe('calculation')
  })

  it('简答题部分正确归因为概念不清', () => {
    const sq = { type: 'short_answer' as const, answer: '有四个角|对边相等', options: null }
    const g = gradeAnswer(sq, '有四个角')
    const cause = inferCause({ question: sq, actualAnswer: '有四个角', grade: g, hintCount: 0 })
    expect(cause.code).toBe('concept_unclear')
  })
})

describe('掌握度 EWMA 更新', () => {
  it('首次答对显著提升，连续答对达到已掌握', () => {
    let state = null as Parameters<typeof applyMasteryUpdate>[0]
    let last = { mastery: 0, level: 'not_started' }
    for (let i = 0; i < 4; i++) {
      const upd = applyMasteryUpdate(state, {
        score: 1,
        isCorrect: true,
        hintCount: 0,
        timeSec: 20,
        causeCode: null,
        now: '2026-12-25T10:00:00.000Z'
      })
      state = upd.next
      last = { mastery: upd.next.mastery, level: upd.level }
    }
    expect(last.mastery).toBeGreaterThan(0.9)
    expect(last.level).toBe('mastered')
    expect(state?.practiceCount).toBe(4)
    expect(state?.accuracy).toBe(1)
  })

  it('答错掌握度下降并记录错因分布，使用提示权重更小', () => {
    const base = applyMasteryUpdate(
      {
        mastery: 0.8,
        accuracy: 0.8,
        practiceCount: 4,
        correctCount: 3,
        hintCount: 0,
        avgTimeSec: 20,
        lastPracticedAt: null,
        errorDistribution: {}
      },
      { score: 0, isCorrect: false, hintCount: 0, timeSec: 30, causeCode: 'concept_unclear', now: '2026-12-25T10:00:00.000Z' }
    )
    expect(base.next.mastery).toBeLessThan(0.8)
    expect(base.delta).toBeLessThan(0)
    expect(base.next.errorDistribution.concept_unclear).toBe(1)
    expect(base.level).toBe('weak')

    const withHint = applyMasteryUpdate(
      {
        mastery: 0.8,
        accuracy: 0.8,
        practiceCount: 4,
        correctCount: 3,
        hintCount: 0,
        avgTimeSec: 20,
        lastPracticedAt: null,
        errorDistribution: {}
      },
      { score: 0, isCorrect: false, hintCount: 2, timeSec: 30, causeCode: 'misread', now: '2026-12-25T10:00:00.000Z' }
    )
    // 使用提示后答错，惩罚幅度更温和
    expect(withHint.next.mastery).toBeGreaterThan(base.next.mastery)
  })
})

describe('错题去重键', () => {
  it('同一知识点下题干仅空白/标点不同视为同一道错题', () => {
    const a = mistakeDedupeKey('kp1', '长方形有四个角。')
    const b = mistakeDedupeKey('kp1', ' 长方形有四个角 ')
    const c = mistakeDedupeKey('kp2', '长方形有四个角。')
    expect(a).toBe(b)
    expect(a).not.toBe(c)
  })
})