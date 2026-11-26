// Starter designs (MJML). Each includes an unsubscribe link and uses web-safe
// fonts so nothing is loaded from the internet.

export interface Starter {
  id: string
  name: string
  description: string
  subject: string
  preheader: string
  mjml: string
}

const head = (accent: string) => `<mj-head>
    <mj-attributes>
      <mj-all font-family="Arial, Helvetica, sans-serif" />
      <mj-text font-size="15px" line-height="1.6" color="#374151" />
      <mj-button background-color="${accent}" color="#ffffff" font-size="15px" font-weight="700" border-radius="8px" inner-padding="14px 28px" />
    </mj-attributes>
  </mj-head>`

const footer = `<mj-section padding="24px 0 32px">
      <mj-column>
        <mj-text align="center" font-size="12px" color="#9ca3af" line-height="1.5">
          You are receiving this because you signed up at {{sender_name|our website}}.<br />
          <a href="{{unsubscribe_url}}" style="color:#6b7280;text-decoration:underline">Unsubscribe</a> · © {{current_year}} {{sender_name|Your Company}}
        </mj-text>
      </mj-column>
    </mj-section>`

export const STARTERS: Starter[] = [
  {
    id: 'blank',
    name: 'Blank',
    description: 'One section and a footer with an unsubscribe link.',
    subject: '',
    preheader: '',
    mjml: `<mjml>
  ${head('#5b4ef0')}
  <mj-body background-color="#f3f4f6" width="600px">
    <mj-section background-color="#ffffff" padding="32px 24px">
      <mj-column>
        <mj-text>Hi {{first_name|there}},</mj-text>
        <mj-text>Start writing your email here.</mj-text>
      </mj-column>
    </mj-section>
    ${footer}
  </mj-body>
</mjml>`
  },
  {
    id: 'newsletter',
    name: 'Newsletter',
    description: 'Header, feature story with button, two-column highlights, social links.',
    subject: 'This month at {{sender_name|our company}}',
    preheader: 'Our latest news, picked for you.',
    mjml: `<mjml>
  ${head('#5b4ef0')}
  <mj-body background-color="#f3f4f6" width="600px">
    <mj-section padding="24px 0 12px">
      <mj-column>
        <mj-text align="center" font-size="20px" font-weight="700" color="#111827" letter-spacing="0.5px">YOUR BRAND</mj-text>
      </mj-column>
    </mj-section>
    <mj-section background-color="#5b4ef0" border-radius="12px 12px 0 0" padding="40px 32px">
      <mj-column>
        <mj-text align="center" color="#ffffff" font-size="28px" font-weight="700" line-height="1.25">Big news this month</mj-text>
        <mj-text align="center" color="#e0e7ff" font-size="16px">Hi {{first_name|there}}, here is what is new and why it matters to you.</mj-text>
        <mj-button background-color="#ffffff" color="#5b4ef0" href="https://example.com">Read the story</mj-button>
      </mj-column>
    </mj-section>
    <mj-section background-color="#ffffff" padding="28px 16px">
      <mj-column>
        <mj-text font-size="17px" font-weight="700" color="#111827">Highlight one</mj-text>
        <mj-text>A short summary of the first highlight. Keep it to two or three sentences.</mj-text>
      </mj-column>
      <mj-column>
        <mj-text font-size="17px" font-weight="700" color="#111827">Highlight two</mj-text>
        <mj-text>A short summary of the second highlight, with a reason to click.</mj-text>
      </mj-column>
    </mj-section>
    <mj-section background-color="#ffffff" border-radius="0 0 12px 12px" padding="0 24px 28px">
      <mj-column>
        <mj-divider border-color="#e5e7eb" border-width="1px" />
        <mj-social font-size="13px" icon-size="24px" mode="horizontal">
          <mj-social-element name="facebook" href="https://facebook.com">Facebook</mj-social-element>
          <mj-social-element name="linkedin" href="https://linkedin.com">LinkedIn</mj-social-element>
          <mj-social-element name="instagram" href="https://instagram.com">Instagram</mj-social-element>
        </mj-social>
      </mj-column>
    </mj-section>
    ${footer}
  </mj-body>
</mjml>`
  },
  {
    id: 'announcement',
    name: 'Announcement',
    description: 'A single message with a strong call to action.',
    subject: '{{first_name|Hello}}, something new is here',
    preheader: 'Be among the first to try it.',
    mjml: `<mjml>
  ${head('#0d9488')}
  <mj-body background-color="#ecfdf5" width="600px">
    <mj-section padding="40px 0 0">
      <mj-column background-color="#ffffff" border-radius="16px" padding="40px 28px">
        <mj-text align="center" font-size="13px" font-weight="700" color="#0d9488" letter-spacing="1px">NEW</mj-text>
        <mj-text align="center" font-size="30px" font-weight="700" color="#111827" line-height="1.2">Introducing something great</mj-text>
        <mj-text align="center">Hi {{first_name|there}}, we built this for teams like {{company|yours}}. Here is what it does in one sentence.</mj-text>
        <mj-button href="https://example.com">Try it now</mj-button>
        <mj-text align="center" font-size="13px" color="#6b7280">Questions? Just reply to this email.</mj-text>
      </mj-column>
    </mj-section>
    ${footer}
  </mj-body>
</mjml>`
  },
  {
    id: 'letter',
    name: 'Plain letter',
    description: 'A personal, text-first email that reads like a note.',
    subject: 'A quick note',
    preheader: '',
    mjml: `<mjml>
  ${head('#111827')}
  <mj-body background-color="#ffffff" width="600px">
    <mj-section padding="32px 24px 8px">
      <mj-column>
        <mj-text>Hi {{first_name|there}},</mj-text>
        <mj-text>I wanted to share a quick update with you. Write your message here as you would write to one person.</mj-text>
        <mj-text>Thanks,<br />{{sender_name|The team}}</mj-text>
      </mj-column>
    </mj-section>
    ${footer}
  </mj-body>
</mjml>`
  }
]

export const STARTER_HTML = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title></title>
</head>
<body style="margin:0;padding:0;background:#f3f4f6;font-family:Arial,Helvetica,sans-serif;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f3f4f6;">
  <tr><td align="center" style="padding:24px 12px;">
    <table role="presentation" width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#ffffff;border-radius:12px;">
      <tr><td style="padding:32px;color:#374151;font-size:15px;line-height:1.6;">
        <p>Hi {{first_name|there}},</p>
        <p>Write your email here.</p>
      </td></tr>
    </table>
    <p style="font-size:12px;color:#9ca3af;">
      <a href="{{unsubscribe_url}}" style="color:#6b7280;">Unsubscribe</a>
    </p>
  </td></tr>
</table>
</body>
</html>`
