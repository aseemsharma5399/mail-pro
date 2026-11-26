import {
  BarChart3,
  FileText,
  LayoutDashboard,
  LayoutTemplate,
  ListOrdered,
  Megaphone,
  PieChart,
  Server,
  Settings,
  Users,
  UsersRound,
  type LucideIcon
} from 'lucide-react'

export type PageId =
  | 'dashboard'
  | 'contacts'
  | 'groups'
  | 'smtp'
  | 'designer'
  | 'templates'
  | 'campaigns'
  | 'queue'
  | 'reports'
  | 'usage'
  | 'settings'

export interface NavItem {
  id: PageId
  label: string
  icon: LucideIcon
  section: 'Overview' | 'Audience' | 'Sending' | 'Content' | 'Insights' | 'System'
  /** Phase in which the page becomes functional (1 = available now; set to 1 once a page ships). */
  phase: number
  summary: string
  planned: string[]
}

export const NAV_ITEMS: NavItem[] = [
  {
    id: 'dashboard',
    label: 'Dashboard',
    icon: LayoutDashboard,
    section: 'Overview',
    phase: 1,
    summary: 'Live overview of your workspace.',
    planned: []
  },
  {
    id: 'contacts',
    label: 'Contacts',
    icon: Users,
    section: 'Audience',
    phase: 1,
    summary: 'Import, edit and manage your contacts and their consent.',
    planned: [
      'CSV and Excel (XLSX) import with column mapping',
      'Manual entry, editing and deletion',
      'Duplicate detection and email validation',
      'Search, filters and custom fields',
      'Unsubscribe and suppression management'
    ]
  },
  {
    id: 'groups',
    label: 'Contact Groups',
    icon: UsersRound,
    section: 'Audience',
    phase: 1,
    summary: 'Organise contacts into groups for campaigns.',
    planned: ['Create, rename and delete groups', 'Add and remove members in bulk', 'Group size and consent breakdown']
  },
  {
    id: 'smtp',
    label: 'SMTP Accounts',
    icon: Server,
    section: 'Sending',
    phase: 1,
    summary: 'Connect Gmail, Outlook, iCloud and custom SMTP servers.',
    planned: [
      'Provider presets with authentication guidance',
      'Connection test and test email',
      'Hourly and daily limits you configure',
      'Enable, disable, error history and statistics'
    ]
  },
  {
    id: 'designer',
    label: 'Template Designer',
    icon: LayoutTemplate,
    section: 'Content',
    phase: 1,
    summary: 'Drag-and-drop email builder with responsive output.',
    planned: [
      'Headings, text, images, buttons, columns, social links, footer',
      'Styling controls and image upload',
      'Desktop and mobile preview',
      'Personalisation variables with fallbacks'
    ]
  },
  {
    id: 'templates',
    label: 'Templates Library',
    icon: FileText,
    section: 'Content',
    phase: 1,
    summary: 'Save, duplicate, import and export email templates.',
    planned: ['Save, duplicate, rename and delete', 'Import and export HTML', 'Edit HTML source', 'Rendered preview']
  },
  {
    id: 'campaigns',
    label: 'Campaigns',
    icon: Megaphone,
    section: 'Sending',
    phase: 1,
    summary: 'Guided campaign wizard, scheduling and history.',
    planned: [
      'Ten-step campaign wizard with final review',
      'Test email before sending',
      'Scheduling, pause, resume and cancel',
      'Campaign history'
    ]
  },
  {
    id: 'queue',
    label: 'Sending Queue',
    icon: ListOrdered,
    section: 'Sending',
    phase: 1,
    summary: 'Persistent background queue with SMTP rotation.',
    planned: [
      'Round robin, weighted, manual and single-account strategies',
      'Respects the limits you configure per account',
      'Controlled retries and restart recovery',
      'Per-recipient status, attempts and last error'
    ]
  },
  {
    id: 'reports',
    label: 'Reports',
    icon: BarChart3,
    section: 'Insights',
    phase: 1,
    summary: 'Campaign results, account-wise sending and CSV export.',
    planned: [
      'SMTP-accepted vs failed vs known bounces',
      'Unsubscribes and account-wise sending',
      'Campaign duration',
      'Clear separation of SMTP acceptance from inbox delivery'
    ]
  },
  {
    id: 'usage',
    label: 'Usage Analytics',
    icon: PieChart,
    section: 'Insights',
    phase: 1,
    summary: 'How the app is used, stored only on this PC.',
    planned: ['Launches, campaigns and emails processed', 'Template and account usage', 'Error statistics and performance']
  },
  {
    id: 'settings',
    label: 'Settings',
    icon: Settings,
    section: 'System',
    phase: 1,
    summary: 'Appearance, defaults, data and diagnostics.',
    planned: []
  }
]
