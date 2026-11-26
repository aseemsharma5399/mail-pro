import type { DesignerDraft } from './DesignerEditor'
import type { HtmlDraft } from './HtmlEditor'

/** What the Template Designer page should open. */
export type EditorTarget =
  | { kind: 'existing'; id: number }
  | { kind: 'new-designer'; draft: DesignerDraft }
  | { kind: 'new-html'; draft: HtmlDraft }
