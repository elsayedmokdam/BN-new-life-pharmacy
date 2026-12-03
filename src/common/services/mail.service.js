import nodemailer from "nodemailer";
import {
  APP_NAME,
  MAIL_FROM,
  NODE_ENV,
  SMTP_HOST,
  SMTP_PASSWORD,
  SMTP_PORT,
  SMTP_SECURE,
  SMTP_USER,
} from "../../config.js";

/** In tests mails are collected here instead of being sent. */
export const mailOutbox = [];

let transporter;
const getTransporter = () => {
  if (!transporter) {
    transporter = nodemailer.createTransport({
      host: SMTP_HOST,
      port: SMTP_PORT,
      secure: SMTP_SECURE,
      auth: SMTP_USER ? { user: SMTP_USER, pass: SMTP_PASSWORD } : undefined,
    });
  }
  return transporter;
};

export const sendEmail = async ({ to, subject, html, text }) => {
  if (NODE_ENV === "test") {
    mailOutbox.push({ to, subject, html, text });
    return;
  }
  if (!SMTP_HOST) {
    if (NODE_ENV === "production") throw new Error("SMTP is not configured");
    console.log(`\n[DEV MAIL] to=${to} subject="${subject}"\n${text}\n`);
    return;
  }
  await getTransporter().sendMail({ from: MAIL_FROM, to, subject, html, text });
};

const escapeHtml = (value) =>
  String(value).replace(
    /[&<>"']/g,
    (character) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      })[character],
  );

// Design tokens matched from global.css
const BRAND = {
  bg: "#f3f6f7",
  card: "#ffffff",
  primary: "#0f766e",
  primaryDark: "#115e59",
  accentBg: "#ccfbf1",
  accentBorder: "#99f6e4",
  foreground: "#0f172a",
  muted: "#5b6878",
  mutedSurface: "#ebf1f2",
  border: "#dfe6e9",
};

const buildEmailLayout = ({
  badge,
  name,
  code,
  minutes,
  enHeading,
  enBody,
  enWarning,
  arHeading,
  arBody,
  arWarning,
}) => {
  const safeName = escapeHtml(name);
  const safeAppName = escapeHtml(APP_NAME);
  const safeCode = escapeHtml(code);

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <link href="https://fonts.googleapis.com/css2?family=Cairo:wght@400;600;700&display=swap" rel="stylesheet" />
</head>
<body style="margin:0;padding:0;background-color:${BRAND.bg};font-family:'Cairo','Segoe UI',Tahoma,Arial,sans-serif;color:${BRAND.foreground};-webkit-font-smoothing:antialiased;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:${BRAND.bg};padding:32px 16px;">
    <tr>
      <td align="center">
        <!-- Main Card -->
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:520px;background-color:${BRAND.card};border:1px solid ${BRAND.border};border-radius:16px;overflow:hidden;box-shadow:0 4px 20px rgba(15,23,42,0.04);">
          
          <!-- Top Brand Header -->
          <tr>
            <td style="background:linear-gradient(135deg, ${BRAND.primary} 0%, ${BRAND.primaryDark} 100%);padding:24px 28px;text-align:center;">
              <div style="display:inline-block;padding:4px 12px;background-color:rgba(255,255,255,0.14);border-radius:999px;color:#ffffff;font-size:11px;font-weight:600;letter-spacing:0.6px;margin-bottom:8px;">
                ${badge}
              </div>
              <h1 style="margin:0;color:#ffffff;font-size:22px;font-weight:700;letter-spacing:0.3px;">
                ${safeAppName}
              </h1>
            </td>
          </tr>

          <!-- English Section (LTR) -->
          <tr>
            <td dir="ltr" style="padding:28px 28px 20px;text-align:left;">
              <p style="margin:0 0 6px;font-size:16px;font-weight:700;color:${BRAND.foreground};">
                ${enHeading}
              </p>
              <p style="margin:0;font-size:14px;line-height:1.6;color:${BRAND.muted};">
                Hello <strong style="color:${BRAND.foreground};">${safeName}</strong>, ${enBody}
              </p>
            </td>
          </tr>

          <!-- Shared OTP Highlight Box -->
          <tr>
            <td style="padding:4px 28px;">
              <div style="background-color:${BRAND.accentBg};border:1.5px dashed ${BRAND.primary};border-radius:12px;padding:18px 16px;text-align:center;">
                <div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:1.2px;color:${BRAND.primaryDark};margin-bottom:6px;">
                  ONE-TIME CODE • رمز التحقق
                </div>
                <div dir="ltr" style="font-family:'Courier New',Courier,monospace;font-size:34px;font-weight:700;letter-spacing:10px;color:${BRAND.primaryDark};line-height:1.2;padding-left:10px;">
                  ${safeCode}
                </div>
                <div style="margin-top:8px;font-size:12px;font-weight:600;color:${BRAND.primary};">
                  Expires in ${minutes} min &nbsp;|&nbsp; صالح لمدة ${minutes} دقائق
                </div>
              </div>
            </td>
          </tr>

          <!-- Arabic Section (RTL) -->
          <tr>
            <td dir="rtl" style="padding:20px 28px 24px;text-align:right;">
              <p style="margin:0 0 6px;font-size:16px;font-weight:700;color:${BRAND.foreground};">
                ${arHeading}
              </p>
              <p style="margin:0;font-size:14px;line-height:1.7;color:${BRAND.muted};">
                مرحباً <strong style="color:${BRAND.foreground};">${safeName}</strong>، ${arBody}
              </p>
            </td>
          </tr>

          <!-- Security Notice Footer -->
          <tr>
            <td style="background-color:${BRAND.mutedSurface};border-top:1px solid ${BRAND.border};padding:16px 28px;">
              <p dir="ltr" style="margin:0 0 8px;font-size:12px;line-height:1.5;color:${BRAND.muted};text-align:left;">
                ${enWarning}
              </p>
              <p dir="rtl" style="margin:0;font-size:12px;line-height:1.6;color:${BRAND.muted};text-align:right;">
                ${arWarning}
              </p>
            </td>
          </tr>

        </table>

        <!-- Outer Footer -->
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:520px;margin-top:16px;">
          <tr>
            <td style="text-align:center;font-size:11px;color:${BRAND.muted};">
              &copy; ${new Date().getFullYear()} ${safeAppName}. Automated security notification.
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
};

export const otpEmail = ({ name, code, minutes }) => ({
  subject: `${APP_NAME} - رمز التحقق / Verification code`,
  text: `Hello ${name},\nYour verification code is ${code} (valid for ${minutes} minutes).\n\nمرحباً ${name}،\nرمز التحقق الخاص بك هو ${code} (صالح لمدة ${minutes} دقائق).`,
  html: buildEmailLayout({
    badge: "SECURITY VERIFICATION",
    name,
    code,
    minutes,
    enHeading: "Verify your sign-in",
    enBody: "use the verification code below to complete your sign-in:",
    enWarning:
      "If you did not try to sign in, please ignore this email and notify your administrator.",
    arHeading: "تأكيد تسجيل الدخول",
    arBody: "استخدم رمز التحقق التالي لإتمام عملية تسجيل الدخول:",
    arWarning:
      "إذا لم تحاول تسجيل الدخول، يُرجى تجاهل هذه الرسالة وإبلاغ المسؤول فوراً.",
  }),
});

export const passwordResetOtpEmail = ({ name, code, minutes }) => ({
  subject: `${APP_NAME} - إعادة تعيين كلمة المرور / Password reset code`,
  text: `Hello ${name},\nYour password reset code is ${code} (valid for ${minutes} minutes).\n\nمرحباً ${name}،\nرمز إعادة تعيين كلمة المرور هو ${code} (صالح لمدة ${minutes} دقائق).`,
  html: buildEmailLayout({
    badge: "PASSWORD RESET",
    name,
    code,
    minutes,
    enHeading: "Reset your password",
    enBody: "use the code below to reset your account password:",
    enWarning:
      "If you did not request a password reset, please ignore this email and notify your administrator.",
    arHeading: "إعادة تعيين كلمة المرور",
    arBody: "استخدم الرمز التالي لإعادة تعيين كلمة المرور الخاصة بحسابك:",
    arWarning:
      "إذا لم تطلب إعادة تعيين كلمة المرور، يُرجى تجاهل هذه الرسالة وإبلاغ المسؤول فوراً.",
  }),
});
