const footerByKind = new Map([
  ['new_sail', 'You received this because New sails is on in your alerts.'],
  ['my_seat', 'You received this because My seat is on in your alerts.'],
  ['chat', 'You received this because Boat chat is on in your alerts.'],
  ['announcement', 'You received this because Announcements is on in your alerts.'],
  ['account', 'You received this because of an account or approval update.'],
]);

interface Notification {
  kind: string;
  subject: string;
  body: string;
  sail_id?: string | null;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

// Link to the sail when the message is about one, else to the app home page.
export function linkFor(appUrl: string, sailId?: string | null): string {
  const u = URL.parse(appUrl);
  if (!sailId || !u || (u.protocol !== 'https:' && u.protocol !== 'http:')) return appUrl;
  u.hash = `/sail/${encodeURIComponent(sailId)}`;
  return u.href;
}

export function renderNotificationEmail({ kind, subject, body, sail_id }: Notification, appUrl: string) {
  const link = linkFor(appUrl, sail_id);
  const text = `${body}\n\n${link ? `${sail_id ? 'Open the sail' : 'Open the app'}: ${link}\n` : ''}\nYou can turn off emails on your Profile page.`;
  const title = escapeHtml(subject);
  const message = escapeHtml(body).replace(/\r\n|\r|\n/g, '<br>');
  const footer = footerByKind.get(kind) ?? 'This is an update from Sailing signup.';
  const profileUrl = URL.parse(appUrl);
  let button = '';
  let preferences = '';

  if (profileUrl && (profileUrl.protocol === 'https:' || profileUrl.protocol === 'http:')) {
    profileUrl.hash = '/profile';
    button = `
        <tr>
          <td style="padding:0 22px 22px;">
            <table role="presentation" cellpadding="0" cellspacing="0" border="0">
              <tr>
                <td bgcolor="#E9A71A" style="border-radius:10px;mso-padding-alt:12px 18px;">
                  <a href="${escapeHtml(link)}" style="display:inline-block;padding:12px 18px;color:#15324A;font-size:16px;font-weight:600;line-height:20px;text-decoration:none;mso-padding-alt:0;">${sail_id ? 'Open the sail' : 'Open the app'}</a>
                </td>
              </tr>
            </table>
          </td>
        </tr>`;
    preferences = ` <a href="${escapeHtml(profileUrl.href)}" style="color:#2C5A7E;text-decoration:underline;">Change alerts on your Profile</a>`;
  }

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${title}</title>
</head>
<body style="margin:0;background:#F6F1E6;color:#15324A;font-family:'Newsreader',Georgia,serif;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#F6F1E6">
    <tr>
      <td align="center" style="padding:16px;">
        <!--[if mso]><table role="presentation" align="center" width="600" cellpadding="0" cellspacing="0"><tr><td><![endif]-->
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#FFFFFF" style="max-width:600px;border:1px solid #DED5C0;border-radius:14px;">
          <tr>
            <td bgcolor="#15324A" style="padding:14px 22px;border-radius:13px 13px 0 0;color:#FFFFFF;font-size:18px;font-weight:600;">Sailing signup</td>
          </tr>
          <tr>
            <td style="padding:20px 22px 16px;color:#15324A;">
              <h1 style="margin:0 0 12px;font-family:'Newsreader',Georgia,serif;font-size:24px;font-weight:600;line-height:1.25;overflow-wrap:anywhere;">${title}</h1>
              <p style="margin:0;font-size:16px;line-height:1.55;overflow-wrap:anywhere;">${message}</p>
            </td>
          </tr>${button}
          <tr>
            <td style="padding:12px 22px 16px;border-top:1px solid #ECE5D6;color:#5E6B73;font-size:13px;line-height:1.5;">${footer}${preferences}</td>
          </tr>
        </table>
        <!--[if mso]></td></tr></table><![endif]-->
      </td>
    </tr>
  </table>
</body>
</html>`;

  return { text, html };
}
