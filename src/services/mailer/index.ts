import nodemailer from 'nodemailer';
import dayjs from 'dayjs';
import { TComment } from '@/types';
import { generateTemplate } from './template';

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
    buttonUrl: `${process.env.DASHBOARD_URL}/auth`,
    buttonText: 'Sign in to manage comments',
    epilogue: ''
  });

  await transporter.sendMail({
    from: `"${process.env.BRAND_NAME}" <${process.env.BOT_EMAIL_ADDR}>`,
    to: userEmail,
    subject: 'You have a new comment!',
    html: template
  });
}

export async function sendMagicLink(userEmail: string, authToken: string) {
  const template = generateTemplate({
    introduction: `Click the link below to sign in to your ${process.env.BRAND_NAME} dashboard.`,
    buttonUrl: `${process.env.DASHBOARD_URL}/dashboard?zoommentToken=${authToken}`,
    buttonText: `Sign in to ${process.env.BRAND_NAME}`,
    epilogue: 'If you did not make this request, you can safely ignore this email.'
  });

  return await transporter.sendMail({
    from: `"${process.env.BRAND_NAME}" <${process.env.BOT_EMAIL_ADDR}>`,
    to: userEmail,
    subject: `Sign in to ${process.env.BRAND_NAME}`,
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

export async function sendLoginCode(
  userEmail: string,
  code: string,
  domain: string,
  purpose: 'login' | 'confirm' = 'login'
) {
  const action = purpose === 'confirm' ? 'confirm your action' : 'sign in';
  const template = generateTemplate({
    introduction: `
      Use this code to ${action} on <b>${domain}</b>:
      <div style="font-size: 32px; font-weight: bold; letter-spacing: 8px; margin: 20px 0; text-align: center;">${code}</div>
      The code expires in 10 minutes. Only enter it on <b>${domain}</b>.
    `,
    buttonUrl: '',
    buttonText: '',
    epilogue:
      'If you did not request this code, you can safely ignore this email. Never share it with anyone.'
  });

  const subject =
    purpose === 'confirm'
      ? `${code} is your ${process.env.BRAND_NAME} confirmation code`
      : `${code} is your ${process.env.BRAND_NAME} sign-in code for ${domain}`;

  await transporter.sendMail({
    from: `"${process.env.BRAND_NAME}" <${process.env.BOT_EMAIL_ADDR}>`,
    to: userEmail,
    subject,
    html: template
  });
}
