/// <reference types="vite/client" />

interface StudyBridge {
  invoke(channel: string, payload?: unknown): Promise<unknown>
  on(event: string, listener: (data: unknown) => void): () => void
  getPathForFile(file: File): string
}

interface Window {
  study: StudyBridge
}