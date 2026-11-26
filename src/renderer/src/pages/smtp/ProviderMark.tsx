import { Cloud, Mail, Server } from 'lucide-react'
import type { SmtpProvider } from '@shared/smtp'

// Neutral marks (no third-party logos): a coloured tile per provider.
const STYLE: Record<SmtpProvider, { cls: string; node: React.ReactNode }> = {
  gmail: { cls: 'pm-gmail', node: 'G' },
  outlook: { cls: 'pm-outlook', node: <Mail size={15} /> },
  icloud: { cls: 'pm-icloud', node: <Cloud size={15} /> },
  custom: { cls: 'pm-custom', node: <Server size={15} /> }
}

export function ProviderMark({ provider, size = 30 }: { provider: SmtpProvider; size?: number }) {
  const s = STYLE[provider]
  return (
    <span className={`provider-mark ${s.cls}`} style={{ width: size, height: size }} aria-hidden>
      {s.node}
    </span>
  )
}
