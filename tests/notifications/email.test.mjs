import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { renderNotificationEmail } from '../../supabase/functions/send-notifications/email.ts';

const appUrl = 'https://example.test/sailing-signup/?lang=en&source=mail';
const subject = '<June & July> "sails"';
const body = "First line\r\n\r\n<a>We're sailing & bringing snacks.</a>";

const footers = {
  new_sail: 'You received this because New sails is on in your alerts.',
  my_seat: 'You received this because My seat is on in your alerts.',
  chat: 'You received this because Boat chat is on in your alerts.',
  announcement: 'You received this because Announcements is on in your alerts.',
  account: 'You received this because of an account or approval update.',
};

for (const [kind, footer] of Object.entries(footers)) {
  test(`renders the ${kind} notification and keeps its plain-text part`, () => {
    const { text, html } = renderNotificationEmail({ kind, subject, body }, appUrl);

    assert.equal(text, `${body}\n\nOpen the app: ${appUrl}\n\nYou can turn off emails on your Profile page.`);
    assert.ok(html.includes('&lt;June &amp; July&gt; &quot;sails&quot;'));
    assert.ok(html.includes('First line<br><br>&lt;a&gt;We&#39;re sailing &amp; bringing snacks.&lt;/a&gt;'));
    assert.ok(!html.includes(subject));
    assert.ok(!html.includes('<a>'));
    assert.ok(html.includes(footer));
    assert.match(html, /href="https:\/\/example\.test\/sailing-signup\/\?lang=en&amp;source=mail"[^>]*>Open the app<\/a>/);
    assert.match(html, /href="https:\/\/example\.test\/sailing-signup\/\?lang=en&amp;source=mail#\/profile"[^>]*>Change alerts on your Profile<\/a>/);
  });
}

test('omits HTML links when APP_URL is empty or uses a non-web scheme', () => {
  const notification = { kind: 'new_sail', subject, body };
  const withoutUrl = renderNotificationEmail(notification, '');
  const nonWebUrl = renderNotificationEmail(notification, 'ftp://example.test/sailing-signup/');

  assert.equal(withoutUrl.text, `${body}\n\n\nYou can turn off emails on your Profile page.`);
  assert.doesNotMatch(withoutUrl.html, /href=/);
  assert.doesNotMatch(nonWebUrl.html, /href=/);
});

for (const filename of ['confirm-signup.html', 'magic-link.html']) {
  test(`uses a one-time code for cross-device sign-in in ${filename}`, async () => {
    const html = await readFile(new URL(`../../supabase/templates/${filename}`, import.meta.url), 'utf8');
    assert.match(html, /<p[^>]*>\{\{ \.Token \}\}<\/p>/);
    assert.match(html, /device where you started/);
    assert.doesNotMatch(html, /ConfirmationURL|TokenHash/);
  });
}

test('a missing Resend key returns a clear 500 and mentions secrets', async () => {
  const { missingKeyResponse } = await import('../../supabase/functions/send-notifications/config.ts');
  const log = console.error;
  console.error = () => {};
  try {
    const res = missingKeyResponse();
    assert.equal(res.status, 500);
    const text = await res.text();
    assert.match(text, /RESEND_API_KEY not set/);
    assert.match(text, /secret \(not a variable\)/);
  } finally {
    console.error = log;
  }
});
