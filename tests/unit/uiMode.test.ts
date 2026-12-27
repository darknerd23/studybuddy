import { describe, expect, it } from 'vitest'
import { uiModeForStage, uiModeForStages } from '../../src/shared/enums'

describe('界面模式按学段自动选择', () => {
  it('小学 → 小朋友，中学 → 少年，本硕 → 自学', () => {
    expect(uiModeForStage('primary')).toBe('kid')
    expect(uiModeForStage('junior')).toBe('teen')
    expect(uiModeForStage('senior')).toBe('teen')
    expect(uiModeForStage('college')).toBe('adult')
    expect(uiModeForStage('graduate')).toBe('adult')
    expect(uiModeForStage(undefined)).toBe('kid')
  })

  it('同一学习者有多种学段时，按最低学段决定界面', () => {
    expect(uiModeForStages(['primary', 'graduate'])).toBe('kid')
    expect(uiModeForStages(['junior', 'graduate'])).toBe('teen')
    expect(uiModeForStages(['college', 'graduate'])).toBe('adult')
    expect(uiModeForStages([])).toBe('kid')
    expect(uiModeForStages(null)).toBe('kid')
  })
})
