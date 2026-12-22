import { html } from 'hono/html'
import type { Child } from 'hono/jsx'
import type { typeConfig } from 'configs'
import wordmark from '../financeWordmark.json'

export interface Branding {
  emailLogoUrl: string;
}

const Layout = ({ children, locale }: {
  branding: Branding;
  children: Child;
  locale: typeConfig.Locale;
}) => html`<!doctype html>
<html lang="${locale}">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
  </head>
  <body style="margin:0;padding:0;background:#f8f5f6;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#f8f5f6">
      <tr>
        <td align="center" style="padding:24px 12px;">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#fffdfb"
            style="max-width:520px;border:1px solid #ded5dc;border-radius:4px;table-layout:fixed;">
            <tr>
              <td align="left" style="padding:22px 6%;border-bottom:1px solid #ded5dc;">
                <img src="cid:${wordmark.content_id}" width="190" height="36" alt="phooey! finance"
                  style="display:block;max-width:100%;height:auto;border:0;font:bold 20px/36px Arial,sans-serif;color:#4b2948;">
              </td>
            </tr>
            <tr>
              <td align="left" style="padding:28px 6%;font:16px/24px Arial,sans-serif;color:#382c36;">
                ${children}
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`

export default Layout
