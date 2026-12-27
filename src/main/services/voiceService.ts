import type { VoiceListenStartDTO, VoiceListenStopDTO, VoiceSpeakResultDTO } from '@shared/types'
import type { Logger } from '../logging/logger'
import { AppError } from '../util/errors'
import { SapiTtsDriver, WindowsAsrDriver, type AsrDriver, type AsrSessionHandle, type TtsDriver } from './voiceDrivers'

export interface VoiceServiceDeps {
  tts?: TtsDriver
  asr?: AsrDriver
  logger?: Logger
}

function sanitizeSpeakText(input: string): string {
  // 去掉控制字符并限制长度，避免异常长文本占用朗读进程
  const cleaned = input
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return cleaned.slice(0, 400)
}

/**
 * 语音服务：朗读（Windows SAPI，本地离线）与按住说话识别（仅按住期间开启，不做后台监听/语音唤醒）。
 * 朗读与识别失败均返回可读错误，由界面回退到看文字 / 键盘 / 点选作答。
 */
export class VoiceService {
  private readonly tts: TtsDriver
  private readonly asr: AsrDriver
  private asrSession: AsrSessionHandle | null = null

  constructor(private readonly deps: VoiceServiceDeps = {}) {
    this.tts = deps.tts ?? new SapiTtsDriver()
    this.asr = deps.asr ?? new WindowsAsrDriver()
  }

  async speak(input: { text: string; rate?: number }): Promise<VoiceSpeakResultDTO> {
    const text = sanitizeSpeakText(input.text ?? '')
    if (!text) throw new AppError('BAD_REQUEST', '没有可以朗读的内容')
    try {
      await this.tts.speak(text, { rate: input.rate ?? 0 })
      return { ok: true, backend: 'sapi' }
    } catch (err) {
      this.deps.logger?.warn('voice', 'tts failed', err)
      throw new AppError('TTS_FAILED', '语音朗读暂时不可用，可以直接看文字提示继续学习')
    }
  }

  stopSpeaking(): { ok: true } {
    this.tts.stop()
    return { ok: true }
  }

  listenStart(timeoutMs = 12000): VoiceListenStartDTO {
    // 同一时间只保留一个识别会话：先结束旧的，避免占用麦克风
    if (this.asrSession) {
      const old = this.asrSession
      this.asrSession = null
      void old.stop().catch(() => undefined)
    }
    try {
      const session = this.asr.start({ timeoutMs })
      if (!session.started) {
        return { started: false, error: session.error ?? '语音识别暂时不可用，请用键盘或点选作答' }
      }
      this.asrSession = session
      return { started: true }
    } catch (err) {
      this.deps.logger?.warn('voice', 'asr start failed', err)
      return { started: false, error: '语音识别启动失败，请用键盘或点选作答' }
    }
  }

  async listenStop(): Promise<VoiceListenStopDTO> {
    const session = this.asrSession
    this.asrSession = null
    if (!session) return { text: null, error: '语音识别没有启动，请按住说话按钮再试一次' }
    try {
      const res = await session.stop()
      if (res.text) return { text: res.text }
      return { text: null, error: res.error ?? '没有听清，请靠近麦克风再说一次，或者直接用键盘写答案' }
    } catch (err) {
      this.deps.logger?.warn('voice', 'asr stop failed', err)
      return { text: null, error: '语音识别失败，请用键盘或点选作答' }
    }
  }

  async dispose(): Promise<void> {
    try {
      this.tts.stop()
    } catch {
      // 忽略
    }
    if (this.asrSession) {
      const session = this.asrSession
      this.asrSession = null
      try {
        await session.stop()
      } catch {
        // 忽略
      }
    }
  }
}