import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import nodemailer from 'nodemailer';

export interface SendPasswordResetEmailParams {
  to: string;
  recipientName?: string | null;
  resetUrl: string;
}

export interface SendPasswordResetOtpEmailParams {
  to: string;
  recipientName?: string | null;
  otp: string;
  expiresInMinutes?: number;
}

@Injectable()
export class MailService implements OnModuleInit {
  private readonly logger = new Logger(MailService.name);

  onModuleInit(): void {
    const isStrictProd =
      process.env.NODE_ENV === 'production' && process.env.SKIP_ENV_VALIDATION !== 'true';
    if (!isStrictProd) return;

    const { missing } = this.getSmtpConfig();
    if (missing.length > 0) {
      this.logger.warn(
        `Gmail SMTP credentials incomplete in production (${missing.join(', ')} missing); OTP email delivery will fail fast with 503.`,
      );
    }
  }

  private cleanEnv(value?: string): string {
    return (value ?? '').trim().replace(/^['"]|['"]$/g, '').trim();
  }

  getFrontendUrl(): string {
    let raw = this.cleanEnv(process.env.FRONTEND_URL) || 'http://localhost:3000';
    if (!/^https?:\/\//i.test(raw)) {
      raw = `https://${raw}`;
    }
    return raw.replace(/\/+$/, '');
  }

  buildPasswordResetUrl(rawToken: string): string {
    return `${this.getFrontendUrl()}/reset-password?token=${encodeURIComponent(rawToken)}`;
  }

  private getSmtpConfig(): {
    smtpUser: string;
    smtpPass: string;
    missing: string[];
  } {
    const smtpUser = this.cleanEnv(process.env.SMTP_USER);
    const smtpPass = this.cleanEnv(process.env.SMTP_PASS).replace(/\s+/g, '');
    const missing: string[] = [];
    if (!smtpUser) missing.push('SMTP_USER');
    if (!smtpPass) missing.push('SMTP_PASS');
    return { smtpUser, smtpPass, missing };
  }

  private escapeHtml(input: string): string {
    return input
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  private formatSmtpError(err: unknown): string {
    if (err && typeof err === 'object') {
      const record = err as { code?: unknown; responseCode?: unknown; message?: unknown };
      const code =
        typeof record.code === 'string' && record.code
          ? record.code
          : typeof record.responseCode === 'number'
            ? String(record.responseCode)
            : '';
      const message =
        typeof record.message === 'string' && record.message
          ? record.message
          : 'SMTP transport rejected the message';
      return code ? `SMTP email failed (${code}): ${message}` : `SMTP email failed: ${message}`;
    }
    return 'SMTP email failed: Unexpected transport error';
  }

  private async dispatchEmail(params: {
    to: string;
    subject: string;
    text: string;
    html: string;
    devFallbackLog: string;
  }): Promise<void> {
    const { smtpUser, smtpPass, missing } = this.getSmtpConfig();

    if (missing.length > 0) {
      if (process.env.NODE_ENV === 'production') {
        throw new Error(`Email delivery is not configured: missing ${missing.join(', ')}`);
      }
      if (process.env.NODE_ENV !== 'test') {
        this.logger.log(params.devFallbackLog);
      }
      return;
    }

    const from = this.cleanEnv(process.env.MAIL_FROM) || `BisTech EMS <${smtpUser}>`;

    // Intentionally disable pooling (`pool` unset/false) for Vercel serverless execution.
    const transporter = nodemailer.createTransport({
      host: 'smtp.gmail.com',
      port: 465,
      secure: true,
      auth: {
        user: smtpUser,
        pass: smtpPass,
      },
    });

    try {
      const info = await transporter.sendMail({
        from,
        to: params.to,
        subject: params.subject,
        text: params.text,
        html: params.html,
      });

      if (info?.messageId) {
        this.logger.log(`Email sent via Gmail SMTP (id=${info.messageId})`);
      }
    } catch (err) {
      const formatted = this.formatSmtpError(err);
      this.logger.error(formatted);
      throw new Error(formatted);
    }
  }

  async sendPasswordResetOtpEmail(params: SendPasswordResetOtpEmailParams): Promise<void> {
    const safeName = params.recipientName?.trim() || 'there';
    const ttlMinutes = params.expiresInMinutes ?? 5;
    const escapedName = this.escapeHtml(safeName);
    const escapedOtp = this.escapeHtml(params.otp);

    await this.dispatchEmail({
      to: params.to,
      subject: 'Your BisTech EMS password reset code',
      text: [
        `Hi ${safeName},`,
        '',
        'We received a request to reset your BisTech EMS password.',
        `Your 6-digit verification code is: ${params.otp}`,
        '',
        `This code is valid for ${ttlMinutes} minutes and can only be used once.`,
        'If you did not request a password reset, you can safely ignore this email.',
      ].join('\n'),
      html: `
        <div style="font-family: Arial, sans-serif; line-height: 1.6; color: #1f2937; max-width: 560px;">
          <h2 style="color: #111827; margin-bottom: 12px;">Password Reset Verification Code</h2>
          <p>Hi ${escapedName},</p>
          <p>Use the 6-digit verification code below to reset your BisTech EMS password. This code expires in <strong>${ttlMinutes} minutes</strong>.</p>
          <div style="margin: 24px 0; padding: 18px 24px; background-color: #f3f7f5; border: 1px solid #cce3d6; border-radius: 12px; text-align: center;">
            <span style="font-family: 'Courier New', monospace; font-size: 32px; font-weight: 700; letter-spacing: 0.32em; color: #1f5c3a;">
              ${escapedOtp}
            </span>
          </div>
          <p style="font-size: 13px; color: #6b7280;">For your security, do not share this code with anyone. If you did not request this password reset, you can safely ignore this email.</p>
        </div>
      `.trim(),
      devFallbackLog: `[Dev] SMTP_USER/SMTP_PASS not configured. Password reset OTP for ${params.to}: ${params.otp}`,
    });
  }

  async sendPasswordResetEmail(params: SendPasswordResetEmailParams): Promise<void> {
    const safeName = params.recipientName?.trim() || 'there';
    const escapedName = this.escapeHtml(safeName);
    const escapedUrl = this.escapeHtml(params.resetUrl);

    await this.dispatchEmail({
      to: params.to,
      subject: 'Reset your BisTech EMS password',
      text: [
        `Hi ${safeName},`,
        '',
        'We received a request to reset your BisTech EMS password.',
        `Reset your password using this link (valid for 15 minutes): ${params.resetUrl}`,
        '',
        'If you did not request a password reset, you can safely ignore this email.',
      ].join('\n'),
      html: `
        <div style="font-family: Arial, sans-serif; line-height: 1.6; color: #1f2937; max-width: 560px;">
          <h2 style="color: #111827; margin-bottom: 12px;">Reset your BisTech EMS password</h2>
          <p>Hi ${escapedName},</p>
          <p>We received a request to reset your password. Click the button below to choose a new password. This link expires in <strong>15 minutes</strong>.</p>
          <p style="margin: 24px 0;">
            <a href="${escapedUrl}" style="display: inline-block; background-color: #2e8b57; color: #ffffff; text-decoration: none; font-weight: 600; padding: 12px 20px; border-radius: 8px;">
              Reset Password
            </a>
          </p>
          <p style="font-size: 13px; color: #4b5563;">Or copy and paste this link into your browser:<br />${escapedUrl}</p>
          <p style="font-size: 13px; color: #6b7280;">If you did not request this password reset, you can safely ignore this email.</p>
        </div>
      `.trim(),
      devFallbackLog: `[Dev] SMTP_USER/SMTP_PASS not configured. Password reset link for ${params.to}: ${params.resetUrl}`,
    });
  }
}
