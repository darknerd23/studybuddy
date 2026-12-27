import { CAUSE_LABEL, type CauseCode } from '@shared/enums'
import type { WeaknessItemDTO, WeaknessReportDTO } from '@shared/types'
import type { Db } from '../db/connection'
import type { KnowledgeRepo } from '../repositories/learningRepo'
import { masteryLevel } from '../repositories/learningRepo'
import { nowIso, safeJsonParse, uid } from '../util/helpers'

export type WeaknessWindow = 7 | 30 | 90
export const WEAKNESS_WINDOWS: WeaknessWindow[] = [7, 30, 90]

const WEAK_SUGGESTION: Record<CauseCode, string> = {
  concept_unclear: '回到课本例题，用自己的话讲一遍概念，再做 3 道基础题确认理解。',
  misread: '做题时先圈出关键词和问题，再读一遍题目，避免看错条件。',
  calculation: '把计算步骤写完整，做完后用逆运算检查一次，每天练 5 分钟口算。',
  method_missing: '先看例题的解题步骤，总结出“第一步做什么、第二步做什么”，再独立做一遍。',
  careless: '养成检查习惯：看清算式符号、抄对数字，做完回头核对一遍。',
  transfer_fail: '把错题换一个问法再练一次，说清楚“为什么这样做”，确认真的学会了。'
}

interface WindowKpStat {
  total: number
  correct: number
}

/**
 * 薄弱点分析（7 / 30 / 90 天窗口）：
 * 纯本地统计，综合近窗口答题正确率、错题数、作业错题、掌握度与趋势，输出可解释排行榜与可执行计划。
 */
export class WeaknessService {
  constructor(private readonly deps: { db: Db; knowledge: KnowledgeRepo }) {}

  report(daysInput: number = 7): WeaknessReportDTO {
    const windowDays = (WEAKNESS_WINDOWS as number[]).includes(daysInput) ? (daysInput as WeaknessWindow) : 7
    const now = new Date()
    const nowMs = now.getTime()
    const curStartIso = new Date(nowMs - windowDays * 86400000).toISOString()
    const prevStartIso = new Date(nowMs - 2 * windowDays * 86400000).toISOString()
    const cutoffIso = nowIso()
    const db = this.deps.db

    const curRows = db.all<{ kp_id: string; total: number; correct: number }>(
      `SELECT kp_id, COUNT(*) AS total, SUM(is_correct) AS correct FROM student_answer
       WHERE kp_id IS NOT NULL AND created_at >= ? AND created_at <= ? GROUP BY kp_id`,
      curStartIso,
      cutoffIso
    )
    const prevRows = db.all<{ kp_id: string; total: number; correct: number }>(
      `SELECT kp_id, COUNT(*) AS total, SUM(is_correct) AS correct FROM student_answer
       WHERE kp_id IS NOT NULL AND created_at >= ? AND created_at < ? GROUP BY kp_id`,
      prevStartIso,
      curStartIso
    )
    const curMap = new Map<string, WindowKpStat>()
    for (const r of curRows) curMap.set(r.kp_id, { total: Number(r.total), correct: Number(r.correct ?? 0) })
    const prevMap = new Map<string, WindowKpStat>()
    for (const r of prevRows) prevMap.set(r.kp_id, { total: Number(r.total), correct: Number(r.correct ?? 0) })

    // 近窗口内管理员已确认/自动收录的作业错题
    const hwRows = db.all<{ kp_id: string; c: number }>(
      `SELECT kp_id, COUNT(*) AS c FROM extracted_homework_question
       WHERE kp_id IS NOT NULL AND is_correct = 0 AND review_status IN ('auto_approved', 'approved')
         AND created_at >= ? AND created_at <= ? GROUP BY kp_id`,
      curStartIso,
      cutoffIso
    )
    const hwMap = new Map<string, number>()
    for (const r of hwRows) hwMap.set(r.kp_id, Number(r.c))

    // 近窗口答题错因分布（仅错题带错因的记录）
    const causeRows = db.all<{ kp_id: string; cause_code: string; c: number }>(
      `SELECT kp_id, cause_code, COUNT(*) AS c FROM student_answer
       WHERE kp_id IS NOT NULL AND is_correct = 0 AND cause_code IS NOT NULL
         AND created_at >= ? AND created_at <= ? GROUP BY kp_id, cause_code`,
      curStartIso,
      cutoffIso
    )
    const causeMap = new Map<string, Map<string, number>>()
    for (const r of causeRows) {
      if (!causeMap.has(r.kp_id)) causeMap.set(r.kp_id, new Map())
      causeMap.get(r.kp_id)!.set(r.cause_code, Number(r.c))
    }
    const hwCauseRows = db.all<{ kp_id: string; cause_code: string; c: number }>(
      `SELECT kp_id, cause_code, COUNT(*) AS c FROM extracted_homework_question
       WHERE kp_id IS NOT NULL AND is_correct = 0 AND cause_code IS NOT NULL
         AND review_status IN ('auto_approved', 'approved') AND created_at >= ? AND created_at <= ?
       GROUP BY kp_id, cause_code`,
      curStartIso,
      cutoffIso
    )
    for (const r of hwCauseRows) {
      if (!causeMap.has(r.kp_id)) causeMap.set(r.kp_id, new Map())
      const m = causeMap.get(r.kp_id)!
      m.set(r.cause_code, (m.get(r.cause_code) ?? 0) + Number(r.c))
    }

    // 未掌握且未忽略的错题数量（全量，用于衡量“积压”）
    const activeMistakeRows = db.all<{ kp_id: string; c: number }>(
      `SELECT kp_id, COUNT(*) AS c FROM mistake
       WHERE review_status != 'ignored' AND mastery_status != 'mastered' GROUP BY kp_id`
    )
    const activeMistakeMap = new Map<string, number>()
    for (const r of activeMistakeRows) activeMistakeMap.set(r.kp_id, Number(r.c))

    const graphRows = this.deps.knowledge.listGraphRows()
    const ranking: WeaknessItemDTO[] = []
    for (const g of graphRows) {
      const stat = curMap.get(g.kp_id)
      const prevStat = prevMap.get(g.kp_id)
      const totalCount = stat?.total ?? 0
      const correctCount = stat?.correct ?? 0
      const practiceCount = Number(g.practice_count ?? 0)
      const mastery = Number(g.mastery ?? 0.3)
      const level = masteryLevel({ practiceCount, mastery })
      const activeMistakeCount = activeMistakeMap.get(g.kp_id) ?? 0
      const hwWrong = hwMap.get(g.kp_id) ?? 0
      const answerWrong = Math.max(0, totalCount - correctCount)
      const wrongCount = answerWrong + hwWrong
      // 无任何错题、也没有练习过的知识点不进薄弱榜
      const lowMasteryPracticed = practiceCount > 0 && level === 'weak'
      if (wrongCount === 0 && !lowMasteryPracticed && activeMistakeCount === 0) continue

      const accuracy = totalCount > 0 ? Math.round((correctCount / totalCount) * 100) / 100 : 0
      const prevAccuracy =
        prevStat && prevStat.total > 0 ? Math.round((prevStat.correct / prevStat.total) * 100) / 100 : accuracy
      const delta = Math.round((accuracy - prevAccuracy) * 100) / 100

      const causeEntries = [...(causeMap.get(g.kp_id)?.entries() ?? [])]
        .map(([code, count]) => ({ code: code as CauseCode, name: CAUSE_LABEL[code as CauseCode] ?? code, count }))
        .sort((a, b) => b.count - a.count)
      const topCause = causeEntries[0] ?? null

      // 可解释的薄弱分：答错越多、作业错题越多、掌握度越低、正确率越低、退步越明显，分数越高
      const rawScore =
        wrongCount * 0.8 +
        hwWrong * 1.2 +
        activeMistakeCount * 0.5 +
        (1 - mastery) * 4 +
        (totalCount > 0 ? (1 - accuracy) * 3 : 0) +
        (delta < -0.15 ? 1 : 0)
      const score = Math.round(rawScore * 100) / 100
      if (score <= 0) continue

      ranking.push({
        kpId: g.kp_id,
        name: g.name,
        chapterTitle: g.chapter_title ?? null,
        textbookTitle: g.textbook_title,
        mastery: Math.round(mastery * 100) / 100,
        accuracy,
        masteryLevel: level,
        wrongCount,
        totalCount,
        homeworkWrongCount: hwWrong,
        score,
        topCause,
        errorTop: causeEntries.slice(0, 3),
        trend: { currentAccuracy: accuracy, previousAccuracy: prevAccuracy, delta },
        suggestion: topCause ? WEAK_SUGGESTION[topCause.code] : '建议先做 3~5 道基础题巩固，再完成一次变式复习，连续两次答对即可摘掉错题标签。'
      })
    }
    ranking.sort((a, b) => b.score - a.score || b.wrongCount - a.wrongCount || a.name.localeCompare(b.name, 'zh'))
    const top = ranking.slice(0, 10)

    // 总览只统计当前窗口数据
    let answeredCount = 0
    let correctTotal = 0
    for (const s of curMap.values()) {
      answeredCount += s.total
      correctTotal += s.correct
    }
    const totalWrong = top.reduce((acc, item) => acc + item.wrongCount, 0)
    const activeKps = new Set<string>([...curMap.keys(), ...hwMap.keys()]).size
    const weakKps = top.filter((r) => r.masteryLevel === 'weak' || r.score >= 3).length
    const overview = {
      activeKps,
      weakKps,
      totalWrong,
      answeredCount,
      accuracy: answeredCount > 0 ? Math.round((correctTotal / answeredCount) * 100) / 100 : 0
    }
    const focusKpNames = top.slice(0, 3).map((r) => r.name)
    const plan = {
      dailyMinutes: top.length >= 3 ? 15 : 10,
      focusKpNames,
      steps: [
        '先打开错题本，看看每道错题的错因，用自己的话说说当时是怎么想的。',
        focusKpNames.length > 0
          ? `针对「${focusKpNames.join('」「')}」完成一组专项练习（建议 5~8 题），做错的题认真看提示。`
          : '选择一个最近学过的知识点，完成一组 5 题的小练习。',
        '隔天完成一次变式复习，同一知识点连续两次答对，就能把错题标记为已掌握。',
        '每周看一次学习报告，定一个小目标；不比较排名，只和昨天的自己比。'
      ]
    }

    const generatedAt = nowIso()
    const snapshotId = uid()
    db.run(
      `INSERT INTO weakness_analysis_snapshot (id, window_days, grade, subject, generated_at, data_cutoff_at, metrics_json, ranking_json, plan_json)
       VALUES (?,?,?,?,?,?,?,?,?)`,
      snapshotId,
      windowDays,
      null,
      null,
      generatedAt,
      cutoffIso,
      JSON.stringify({ overview, windows: WEAKNESS_WINDOWS }),
      JSON.stringify(top),
      JSON.stringify(plan)
    )

    return {
      windowDays,
      generatedAt,
      dataCutoffAt: cutoffIso,
      snapshotId,
      overview,
      ranking: top,
      plan
    }
  }

  /** 读取最近一次保存的薄弱点快照（用于验证历史留痕） */
  latestSnapshot(days: WeaknessWindow): { id: string; generatedAt: string; ranking: WeaknessItemDTO[] } | null {
    const row = this.deps.db.get<{ id: string; generated_at: string; ranking_json: string }>(
      'SELECT id, generated_at, ranking_json FROM weakness_analysis_snapshot WHERE window_days = ? ORDER BY generated_at DESC LIMIT 1',
      days
    )
    if (!row) return null
    return { id: row.id, generatedAt: row.generated_at, ranking: safeJsonParse<WeaknessItemDTO[]>(row.ranking_json, []) }
  }
}