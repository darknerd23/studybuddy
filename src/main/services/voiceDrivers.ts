import { spawn, type ChildProcess } from 'node:child_process'

/** 语音合成驱动：把文本朗读出来（Windows 使用系统自带 SAPI，本地离线，不联网） */
export interface TtsDriver {
  speak(text: string, opts: { rate: number }): Promise<void>
  stop(): void
}

/** 单次语音识别会话（按住说话期间存在，松开即结束并释放麦克风） */
export interface AsrSessionHandle {
  started: boolean
  error?: string
  stop(): Promise<{ text: string | null; error?: string }>
}

export interface AsrDriver {
  start(opts: { timeoutMs: number }): AsrSessionHandle
}

function clampRate(rate: number): number {
  if (!Number.isFinite(rate)) return 0
  return Math.max(-5, Math.min(5, Math.round(rate)))
}

/**
 * Windows SAPI 语音朗读：通过系统 PowerShell 调用 System.Speech（离线、无需额外安装）。
 * 文本通过 stdin 传入，避免命令行转义与注入问题。
 */
export class SapiTtsDriver implements TtsDriver {
  private proc: ChildProcess | null = null
  private readonly stopping = new WeakSet<ChildProcess>()

  speak(text: string, opts: { rate: number }): Promise<void> {
    this.stop()
    return new Promise((resolve, reject) => {
      if (process.platform !== 'win32') {
        reject(new Error('当前系统不支持 Windows 语音朗读'))
        return
      }
      const script = [
        'Add-Type -AssemblyName System.Speech',
        '$ErrorActionPreference = "Stop"',
        '$text = [Console]::In.ReadToEnd()',
        'if ([string]::IsNullOrWhiteSpace($text)) { exit 0 }',
        '$s = New-Object System.Speech.Synthesis.SpeechSynthesizer',
        `$s.Rate = ${clampRate(opts.rate)}`,
        '$s.Speak($text)',
        '$s.Dispose()'
      ].join('; ')
      let proc: ChildProcess
      try {
        proc = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], {
          windowsHide: true,
          stdio: ['pipe', 'ignore', 'pipe']
        })
      } catch (err) {
        reject(err instanceof Error ? err : new Error('无法启动语音朗读'))
        return
      }
      this.proc = proc
      let stderr = ''
      let settled = false
      const finish = (fn: () => void): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        if (this.proc === proc) this.proc = null
        fn()
      }
      const timer = setTimeout(() => {
        this.stopping.add(proc)
        try {
          proc.kill()
        } catch {
          // 忽略结束失败
        }
        finish(() => reject(new Error('语音朗读超时')))
      }, 25000)
      proc.stderr?.on('data', (chunk: Buffer) => {
        stderr += chunk.toString('utf8')
      })
      proc.on('error', (err) => {
        finish(() => reject(err))
      })
      proc.on('close', (code) => {
        if (this.stopping.has(proc)) {
          finish(() => resolve())
          return
        }
        if (code === 0) finish(() => resolve())
        else finish(() => reject(new Error(stderr.trim().slice(0, 140) || `语音朗读进程退出（${code ?? '未知'}）`)))
      })
      try {
        proc.stdin?.write(text, 'utf8')
        proc.stdin?.end()
      } catch {
        // 写入失败由 close/error 统一处理
      }
    })
  }

  stop(): void {
    const proc = this.proc
    if (!proc) return
    this.stopping.add(proc)
    this.proc = null
    try {
      proc.kill()
    } catch {
      // 忽略结束失败
    }
  }
}

/**
 * Windows 系统语音识别（按住说话）：使用 System.Speech 的 DictationGrammar，
 * 仅在会话期间占用麦克风；系统缺少中文识别组件或没有麦克风时返回可读错误，界面回退键盘/点选作答。
 */
export class WindowsAsrDriver implements AsrDriver {
  start(opts: { timeoutMs: number }): AsrSessionHandle {
    if (process.platform !== 'win32') {
      return { started: false, error: '当前系统不支持 Windows 语音识别，请用键盘或点选作答', stop: async () => ({ text: null }) }
    }
    const timeoutMs = Math.max(3000, Math.min(20000, opts.timeoutMs))
    const script = [
      'Add-Type -AssemblyName System.Speech',
      '$ErrorActionPreference = "Stop"',
      'try {',
      "$c = [System.Speech.Recognition.SpeechRecognitionEngine]::new([System.Globalization.CultureInfo]::GetCultureInfo('zh-CN'))",
      '$c.LoadGrammar([System.Speech.Recognition.DictationGrammar]::new())',
      '$c.SetInputToDefaultAudioDevice()',
      "$c.add_SpeechRecognized([System.Speech.Recognition.SpeechRecognizedEventHandler]{ param($s,$e); [Console]::Out.WriteLine('RESULT:' + $e.Result.Text); [Console]::Out.Flush() })",
      '$c.RecognizeAsync([System.Speech.Recognition.RecognizeMode]::Multiple)',
      `Start-Sleep -Milliseconds ${timeoutMs}`,
      '$c.Dispose()',
      "} catch { [Console]::Out.WriteLine('ERROR:' + $_.Exception.Message); [Console]::Out.Flush(); exit 1 }"
    ].join(';')
    let proc: ChildProcess
    try {
      proc = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe']
      })
    } catch (err) {
      return {
        started: false,
        error: err instanceof Error ? `语音识别启动失败：${err.message.slice(0, 60)}` : '语音识别启动失败',
        stop: async () => ({ text: null })
      }
    }
    let latestText: string | null = null
    let rawError: string | null = null
    let stdoutBuf = ''
    let closed = false
    proc.stdout?.on('data', (chunk: Buffer) => {
      stdoutBuf += chunk.toString('utf8')
      const lines = stdoutBuf.split(/\r?\n/)
      stdoutBuf = lines.pop() ?? ''
      for (const line of lines) {
        const t = line.trim()
        if (t.startsWith('RESULT:')) {
          const val = t.slice('RESULT:'.length).trim()
          if (val) latestText = val
        } else if (t.startsWith('ERROR:')) {
          rawError = t.slice('ERROR:'.length).trim()
        }
      }
    })
    proc.on('error', (err) => {
      rawError = err.message
    })
    proc.on('close', () => {
      closed = true
    })
    const handle: AsrSessionHandle = {
      started: true,
      stop: async () => {
        if (closed) {
          return latestText ? { text: latestText } : { text: null, error: friendlyAsrError(rawError) }
        }
        try {
          proc.kill()
        } catch {
          // 忽略结束失败
        }
        // 等待进程收尾（最多 1 秒），确保已输出的识别结果被读取
        for (let i = 0; i < 10 && !closed; i++) await new Promise((r) => setTimeout(r, 100))
        if (latestText) return { text: latestText }
        return { text: null, error: friendlyAsrError(rawError) }
      }
    }
    return handle
  }
}

function friendlyAsrError(raw: string | null): string {
  if (!raw) return '没有听清，请靠近麦克风再说一次，或者直接用键盘写答案'
  if (/culture|recognizer|语言|未安装|找不到/i.test(raw)) {
    return '系统未安装中文语音识别组件，请改用键盘或点选作答'
  }
  if (/audio|音频|麦克风|device|设备/i.test(raw)) {
    return '没有检测到可用的麦克风，请用键盘或点选作答'
  }
  return '语音识别暂时不可用，请用键盘或点选作答'
}