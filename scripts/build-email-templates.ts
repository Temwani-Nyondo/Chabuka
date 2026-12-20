// Builds the Supabase account emails (supabase/templates/*.html) from the shared Chabuka email layout.
// Run: npx tsx scripts/build-email-templates.ts. Applied to the live project through the Supabase Management API
// (mailer_templates_*_content and mailer_subjects_*); config.toml is local-only, never `supabase config push`.
import fs from 'node:fs';
import { brandedEmail } from '../apps/api/src/emailLayout.js';

const ignore = "If you didn't ask for this, you can ignore this email.";
export const TEMPLATES = {
  confirmation: {
    subject: 'Confirm your email for Chabuka',
    html: brandedEmail({
      preheader: 'One tap and you are in.',
      heading: 'Confirm your email',
      paragraphs: ['Tap the button to confirm {{ .Email }} and finish setting up Chabuka. If someone invited you to a game, team or club, we will take you straight to it.'],
      button: { label: 'Confirm email', url: '{{ .ConfirmationURL }}' },
      note: "If you didn't sign up for Chabuka, you can ignore this email.",
    }),
  },
  magic_link: {
    subject: 'Your Chabuka sign-in link',
    html: brandedEmail({
      preheader: 'Tap to sign in to Chabuka.',
      heading: 'Sign in to Chabuka',
      paragraphs: ['Tap the button to sign in. The link works once and expires soon.'],
      button: { label: 'Sign in', url: '{{ .ConfirmationURL }}' },
      note: ignore,
    }),
  },
  recovery: {
    subject: 'Reset your Chabuka password',
    html: brandedEmail({
      preheader: 'Choose a new password for Chabuka.',
      heading: 'Reset your password',
      paragraphs: ['We got a request to reset the password for {{ .Email }}. Tap the button to choose a new one.'],
      button: { label: 'Choose a new password', url: '{{ .ConfirmationURL }}' },
      note: "If you didn't ask for this, you can ignore this email. Your password stays the same.",
    }),
  },
  invite: {
    subject: "You're invited to Chabuka",
    html: brandedEmail({
      preheader: 'Games, teams and leagues near you.',
      heading: "You're invited to Chabuka",
      paragraphs: ['Chabuka is where people near you find games, join teams and play in leagues. Tap the button to accept and set up your account.'],
      button: { label: 'Accept invite', url: '{{ .ConfirmationURL }}' },
      note: ignore,
    }),
  },
  email_change: {
    subject: 'Confirm your new email for Chabuka',
    html: brandedEmail({
      preheader: 'Confirm the change to your Chabuka email.',
      heading: 'Confirm your new email',
      paragraphs: ['Tap the button to use {{ .NewEmail }} for your Chabuka account.'],
      button: { label: 'Confirm new email', url: '{{ .ConfirmationURL }}' },
      note: "If you didn't ask for this change, you can ignore this email and nothing changes.",
    }),
  },
};

for (const [k, t] of Object.entries(TEMPLATES)) fs.writeFileSync(`supabase/templates/${k}.html`, t.html);
fs.writeFileSync('supabase/templates/subjects.json', JSON.stringify(Object.fromEntries(Object.entries(TEMPLATES).map(([k, t]) => [k, t.subject])), null, 2) + '\n');
console.log('wrote', Object.keys(TEMPLATES).join(', '));
