import { describe, expect, it } from 'vitest'
import { VoiceService } from '../../src/main/services/voiceService'
import type { AsrDriver, AsrSessionHandle, TtsDriver } from '../../src/main/services/voiceDrivers'

class FakeTts implements TtsDriver {
  spoken: { text: string; rate: number }[] = []
  stopped = 0
  failNext = false
  async speak(text: string, opts: { rate: number }): Promise<void> {
    if (this.failNext) {
      this.failNext = false
      throw new Error('SAPI 不可用')
    }
    this.spoken.push({ text, rate: opts.rate })
  }
  stop(): void {
    this.stopped += 1
  }
}

class FakeAsr implements AsrDriver {
  starts = 0
  error: string | undefined
  nextResult: { text: string | null; error?: string } = { text: '长方形' }
  stoppedSessions = 0
  start(): AsrSessionHandle {
    this.starts += 1
    if (this.error) {
      return { started: false, error: this.error, stop: async () => ({ text: null }) }
    }
    const driver = this
    return {
      started: true,
      stop: async () => {
        driver.stoppedSessions += 1
        return driver.nextResult
      }
    }
  }
}

describe('语音服务（朗读与按住说话识别）', () => {
  it('朗读会清理控制字符与超长文本并调用驱动；失败时给出可读降级错误', async () => {
    const tts = new FakeTts()
    const voice = new VoiceService({ tts, asr: new FakeAsr() })
    const longText = '题目\u0007内容' + '啊'.repeat(500)
    const res = await voice.speak({ text: longText, rate: 2 })
    expect(res).toEqual({ ok: true, backend: 'sapi' })
    expect(tts.spoken).toHaveLength(1)
    expect(tts.spoken[0].rate).toBe(2)
    expect(tts.spoken[0].text.length).toBeLessThanOrEqual(400)
    expect(tts.spoken[0].text).not.toContain('\u0007')

    await expect(voice.speak({ text: '   \n ' })).rejects.toMatchObject({ code: 'BAD_REQUEST' })

    tts.failNext = true
    await expect(voice.speak({ text: '读一读' })).rejects.toMatchObject({ code: 'TTS_FAILED' })

    voice.stopSpeaking()
    expect(tts.stopped).toBeGreaterThanOrEqual(1)
  })

  it('按住说话：启动后松开返回识别文字；无结果或不可用时返回可读错误', async () => {
    const asr = new FakeAsr()
    const voice = new VoiceService({ tts: new FakeTts(), asr })

    expect(voice.listenStart()).toEqual({ started: true })
    expect(await voice.listenStop()).toEqual({ text: '长方形' })

    // 未启动直接松开
    const notStarted = await voice.listenStop()
    expect(notStarted.text).toBeNull()
    expect(notStarted.error).toBeTruthy()

    // 说出的话没听清
    asr.nextResult = { text: null, error: '没有听清，请靠近麦克风再说一次' }
    voice.listenStart()
    const unclear = await voice.listenStop()
    expect(unclear).toEqual({ text: null, error: '没有听清，请靠近麦克风再说一次' })

    // 系统缺少中文识别组件
    asr.error = '系统未安装中文语音识别组件，请改用键盘或点选作答'
    expect(voice.listenStart()).toEqual({ started: false, error: asr.error })
    expect((await voice.listenStop()).text).toBeNull()
  })

  it('重复按住时会先结束旧会话，避免同时占用麦克风；关闭服务时释放资源', async () => {
    const tts = new FakeTts()
    const asr = new FakeAsr()
    const voice = new VoiceService({ tts, asr })
    expect(voice.listenStart().started).toBe(true)
    await new Promise((r) => setTimeout(r, 10))
    expect(voice.listenStart().started).toBe(true)
    await new Promise((r) => setTimeout(r, 10))
    expect(asr.stoppedSessions).toBeGreaterThanOrEqual(1)
    await voice.dispose()
    expect(tts.stopped).toBeGreaterThanOrEqual(1)
    expect(asr.stoppedSessions).toBeGreaterThanOrEqual(2)
  })

  it('默认构造（Windows SAPI/ASR 驱动）不会在未使用时启动任何进程，停止操作安全', async () => {
    const voice = new VoiceService()
    expect(voice.stopSpeaking()).toEqual({ ok: true })
    await expect(voice.listenStop()).resolves.toMatchObject({ text: null })
  })
})