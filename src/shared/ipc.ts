/** 主进程与渲染进程之间的 IPC 通道（白名单） */
export const IPC = {
  appInfo: 'app:info',
  appOpenDataDir: 'app:openDataDir',
  settingsGetAll: 'settings:getAll',
  settingsSet: 'settings:set',

  parentStatus: 'parent:status',
  parentSetPin: 'parent:setPin',
  parentVerifyPin: 'parent:verifyPin',
  parentLock: 'parent:lock',
  parentUnlocked: 'parent:unlocked',

  textbookPickAndImport: 'textbook:pickAndImport',
  textbookImportPaths: 'textbook:importPaths',
  textbookList: 'textbook:list',
  textbookAiOutline: 'textbook:aiOutline',
  textbookAiCreate: 'textbook:aiCreate',
  learnerList: 'profile:list',
  learnerCreate: 'profile:create',
  learnerRename: 'profile:rename',
  learnerRemove: 'profile:remove',
  learnerSwitch: 'profile:switch',
  textbookGet: 'textbook:get',
  textbookReparse: 'textbook:reparse',
  textbookDelete: 'textbook:delete',
  textbookRestore: 'textbook:restore',
  textbookPurge: 'textbook:purge',
  textbookVersions: 'textbook:versions',
  textbookRestoreVersion: 'textbook:restoreVersion',
  textbookExport: 'textbook:export',

  modelList: 'model:list',
  modelSave: 'model:save',
  modelDelete: 'model:delete',
  modelTest: 'model:test',
  modelSetDefault: 'model:setDefault',

  backupCreate: 'backup:create',
  backupList: 'backup:list',

  jobList: 'job:list',

  /* ------------------------------- 阶段 2 ------------------------------- */
  knowledgeGraph: 'knowledge:graph',
  questionGenerate: 'question:generate',
  questionAutoGenerate: 'question:autoGenerate',
  questionList: 'question:list',
  questionReview: 'question:review',
  questionBulkReview: 'question:bulkReview',
  questionDelete: 'question:delete',
  questionRegenerate: 'question:regenerate',
  practiceHome: 'practice:home',
  practiceScope: 'practice:scope',
  practiceStart: 'practice:start',
  practiceActive: 'practice:active',
  practiceGet: 'practice:get',
  practiceAnswer: 'practice:answer',
  practiceSetCause: 'practice:set-cause',
  practiceFinish: 'practice:finish',
  practiceHistory: 'practice:history',
  /** 答题页追问边栏：针对当前题目向 AI 教练提问（苏格拉底式引导） */
  coachAsk: 'coach:ask',
  /** 追问沉淀：按知识点排行、最近问答与建议（管理端「思考卡点」） */
  coachInsights: 'coach:insights',

  /* --------------------------- 读一读 · 记一记 --------------------------- */
  lessonOverview: 'lesson:overview',
  lessonGet: 'lesson:get',
  lessonDue: 'lesson:due',
  lessonReview: 'lesson:review',
  lessonClear: 'lesson:clear',
  mistakeList: 'mistake:list',
  mistakeGroups: 'mistake:groups',
  mistakeGet: 'mistake:get',
  mistakeUpdate: 'mistake:update',

  /* ------------------------------- 阶段 3 ------------------------------- */
  reviewToday: 'review:today',
  reportGet: 'report:get',
  reportAiSummary: 'report:ai-summary',

  /* ------------------------------- 阶段 4 ------------------------------- */
  homeworkPickAndImport: 'homework:pickAndImport',
  homeworkImportPaths: 'homework:importPaths',
  homeworkList: 'homework:list',
  homeworkGet: 'homework:get',
  homeworkReview: 'homework:review',
  homeworkReprocess: 'homework:reprocess',
  homeworkDelete: 'homework:delete',
  homeworkExport: 'homework:export',
  weaknessGet: 'weakness:get',
  weaknessReview: 'weakness:review',

  /* ------------------------------- 阶段 5 ------------------------------- */
  backupRestore: 'backup:restore',
  voiceSpeak: 'voice:speak',
  voiceStop: 'voice:stop',
  voiceListenStart: 'voice:listen-start',
  voiceListenStop: 'voice:listen-stop'
} as const

export const EVENTS = {
  jobUpdate: 'job:update'
} as const

export type IpcChannel = (typeof IPC)[keyof typeof IPC]