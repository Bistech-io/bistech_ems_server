import { Injectable, Logger } from '@nestjs/common';
import { Resend } from 'resend';

export interface SendPasswordResetEmailParams {
  to: string;
  recipientName?: string | null;
  resetUrl: string;
}

@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);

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

  private getResendApiKey(): string | null {
    const key = this.cleanEnv(process.env.RESEND_API_KEY);
    return key ? key : null;
  }

  private escapeHtml(input: string): string {
    return input
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  async sendPasswordResetEmail(params: SendPasswordResetEmailParams): Promise<void> {
    const apiKey = this.getResendApiKey();
    const safeName = params.recipientName?.trim() || 'there';

    if (!apiKey) {
      if (process.env.NODE_ENV === 'production') {
        throw new Error('Email delivery is not configured: RESEND_API_KEY is missing');
      }
      if (process.env.NODE_ENV !== 'test') {
        this.logger.log(
          `[Dev] RESEND_API_KEY not configured. Password reset link for ${params.to}: ${params.resetUrl}`,
        );
      }
      return;
    }

    const from =
      this.cleanEnv(process.env.RESEND_FROM) ||
      this.cleanEnv(process.env.MAIL_FROM) ||
      'BisTech EMS <onboarding@resend.dev>';

    const escapedName = this.escapeHtml(safeName);
    const escapedUrl = this.escapeHtml(params.resetUrl);

    const resend = new Resend(apiKey);
    const { data, error } = await resend.emails.send({
      from,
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
    });

    if (error) {
      throw new Error(`Resend email failed (${error.name}): ${error.message}`);
    }

    if (data?.id) {
      this.logger.log(`Password reset email queued via Resend (id=${data.id})`);
    }
  }
}
