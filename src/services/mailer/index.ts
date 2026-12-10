import nodemailer from 'nodemailer';
import dayjs from 'dayjs';
import { TComment } from '@/types';
import { generateTemplate } from './template';

/** The URL if it is an absolute http(s) URL (pageUrl is user-supplied) */
const safeHttpUrl = (value: string): string | null => {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
};

const transporter = nodemailer.createTransport({
  port: parseInt(`${process.env.BOT_EMAIL_PORT}`) || 465,
  host: process.env.BOT_EMAIL_HOST || 'smtp.gmail.com',
  secure: true,
  auth: {
    user: process.env.BOT_EMAIL_ADDR,
    pass: process.env.BOT_EMAIL_PASS
  }
});

export async function sendCommentNotification(userEmail: string, comment: TComment) {
  const date = dayjs(comment.createdAt).format('DD MMM YYYY - HH:mm');
  const template = generateTemplate({
    introduction: `
      <p>You have a new comment!</p>
      <div style="font-size: 14px; line-height: 27px; margin-top: 10px;"> 
        <div><b>User:</b> ${comment.author}</div>
        <div><b>Date:</b> ${date}</div>
        <div><b>Page:</b> ${comment.pageUrl}</div>
        <div><b>Comment:</b> ${comment.body}</div>
      </div>
    `,
    // The owner manages comments from the widget on the page itself
    buttonUrl: safeHttpUrl(comment.pageUrl) || `${process.env.DASHBOARD_URL}`,
    buttonText: 'Open the page',
    epilogue: ''
  });

  await transporter.sendMail({
    from: `"${process.env.BRAND_NAME}" <${process.env.BOT_EMAIL_ADDR}>`,
    to: userEmail,
    subject: 'You have a new comment!',
    html: template
  });
}

export async function sendEmailVerificationLink({
  userEmail,
  authToken,
  pageUrl
}: {
  userEmail: string;
  authToken: string;
  pageUrl: string;
}) {
  const template = generateTemplate({
    introduction: `Please confirm your email address to be able to manage your comment.`,
    buttonUrl: `${pageUrl}?zoommentToken=${authToken}`,
    buttonText: `Confirm`,
    epilogue: 'If you did not make this request, you can safely ignore this email.'
  });

  await transporter.sendMail({
    from: `"${process.env.BRAND_NAME}" <${process.env.BOT_EMAIL_ADDR}>`,
    to: userEmail,
    subject: 'You have added comment!',
    html: template
  });
}

/** What each code purpose does, as said in the email (domain is HTML-escaped by the caller) */
const codeActions = (domain: string, brand: string) => ({
  login: { text: `sign in on <b>${domain}</b>`, subject: `sign-in code for ${domain}` },
  'delete-site': {
    text: `<b>disconnect ${domain}</b> from ${brand}. Its comments are kept, but you will no longer manage them`,
    subject: `code to disconnect ${domain}`
  },
  'delete-account': {
    text: `<b>permanently delete your ${brand} account</b> and disconnect all your sites. You requested it on <b>${domain}</b>`,
    subject: `code to DELETE your account`
  }
});

const escapeHtml = (value: string) =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

export async function sendLoginCode(
  userEmail: string,
  code: string,
  domain: string,
  purpose: 'login' | 'delete-site' | 'delete-account' = 'login'
) {
  const brand = `${process.env.BRAND_NAME}`;
  const action = codeActions(escapeHtml(domain), escapeHtml(brand))[purpose];
  const template = generateTemplate({
    introduction: `
      Use this code to ${action.text}:
      <div style="font-size: 32px; font-weight: bold; letter-spacing: 8px; margin: 20px 0; text-align: center;">${code}</div>
      The code expires in 10 minutes. Only enter it on <b>${domain}</b>.
    `,
    buttonUrl: '',
    buttonText: '',
    epilogue:
      'If you did not request this code, you can safely ignore this email. Never share it with anyone.'
  });

  // The subject is plain text: the unescaped domain is fine there
  const subject = `${code} is your ${brand} ${codeActions(domain, brand)[purpose].subject}`;

  await transporter.sendMail({
    from: `"${process.env.BRAND_NAME}" <${process.env.BOT_EMAIL_ADDR}>`,
    to: userEmail,
    subject,
    html: template
  });
}
