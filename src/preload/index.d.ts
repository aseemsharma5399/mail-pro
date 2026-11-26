import type { MailStudioApi } from './index'

declare global {
  interface Window {
    api: MailStudioApi
  }
}

export {}
