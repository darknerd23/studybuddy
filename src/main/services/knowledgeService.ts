import type { Subject } from '@shared/enums'
import type { KnowledgeGraphDTO, KnowledgeNodeDTO, MasteryDTO } from '@shared/types'
import type { KnowledgeRepo, QuestionRepo, GraphRow } from '../repositories/learningRepo'
import { masteryLevel } from '../repositories/learningRepo'
import { safeJsonParse } from '../util/helpers'

function toMastery(row: GraphRow): MasteryDTO {
  const practiceCount = Number(row.practice_count ?? 0)
  const mastery = Number(row.mastery ?? 0.3)
  return {
    mastery,
    accuracy: Number(row.accuracy ?? 0),
    practiceCount,
    correctCount: Number(row.correct_count ?? 0),
    hintCount: Number(row.hint_count ?? 0),
    avgTimeSec: Number(row.avg_time_sec ?? 0),
    lastPracticedAt: row.last_practiced_at,
    level: masteryLevel({ practiceCount, mastery }),
    errorDistribution: safeJsonParse<Record<string, number>>(row.error_distribution_json, {})
  }
}

/** 知识图谱：知识点节点 + 掌握度状态 + 同章节关联边 */
export class KnowledgeService {
  constructor(private readonly deps: { knowledge: KnowledgeRepo; questions: QuestionRepo }) {}

  graph(filter: { textbookId?: string; onlyWeak?: boolean } = {}): KnowledgeGraphDTO {
    const rows = this.deps.knowledge.listGraphRows(filter.textbookId ? { textbookId: filter.textbookId } : {})
    let nodes: KnowledgeNodeDTO[] = rows.map((row) => ({
      id: `kp:${row.kp_id}`,
      kpId: row.kp_id,
      name: row.name,
      description: row.description,
      textbookId: row.textbook_id,
      textbookTitle: row.textbook_title,
      subject: row.subject as Subject,
      grade: row.grade,
      chapterId: row.chapter_id,
      chapterTitle: row.chapter_title,
      origin: (row.origin as KnowledgeNodeDTO['origin']) ?? 'textbook',
      reviewStatus: (row.review_status as KnowledgeNodeDTO['reviewStatus']) ?? 'pending',
      ref: safeJsonParse(row.textbook_ref_json, null),
      mastery: toMastery(row),
      questionCount: Number(row.question_count ?? 0)
    }))
    if (filter.onlyWeak) {
      nodes = nodes.filter((n) => n.mastery.level === 'weak')
    }
    const nodeIds = new Set(nodes.map((n) => n.id))
    // 同一章节内相邻知识点建立关联边，便于在图上看到知识之间的前后联系
    const edges: KnowledgeGraphDTO['edges'] = []
    const byChapter = new Map<string, { id: string; order: number }[]>()
    for (const n of nodes) {
      if (!n.chapterId) continue
      const arr = byChapter.get(n.chapterId) ?? []
      arr.push({ id: n.id, order: arr.length })
      byChapter.set(n.chapterId, arr)
    }
    for (const arr of byChapter.values()) {
      for (let i = 0; i < arr.length - 1; i++) {
        const a = arr[i]
        const b = arr[i + 1]
        if (nodeIds.has(a.id) && nodeIds.has(b.id)) {
          edges.push({ source: a.id, target: b.id, relation: 'related' })
        }
      }
    }
    const stats = this.deps.knowledge.counts()
    return { nodes, edges, stats }
  }
}