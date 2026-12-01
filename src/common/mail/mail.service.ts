import { Injectable, Logger } from '@nestjs/common';
import nodemailer, { type Transporter } from 'nodemailer';

export interface SendPasswordResetEmailParams {
  to: string;
  recipientName?: string | null;
  resetUrl: string;
}

@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);

  getFrontendUrl(): string {
    const raw = process.env.FRONTEND_URL?.trim() || 'http://localhost:3000';
    return raw.replace(/\/+$/, '');
  }

  buildPasswordResetUrl(rawToken: string): string {
    return `${this.getFrontendUrl()}/reset-password?token=${encodeURIComponent(rawToken)}`;
  }

  private createTransporter(): Transporter | null {
    const host = process.env.SMTP_HOST?.trim();
    if (!host) {
      return null;
    }

    const parsedPort = Number(process.env.SMTP_PORT?.trim() || '587');
    const port = Number.isFinite(parsedPort) && parsedPort > 0 ? parsedPort : 587;
    const user = process.env.SMTP_USER?.trim();
    const pass = process.env.SMTP_PASS?.trim();

    return nodemailer.createTransport({
      host,
      port,
      secure: port === 465,
      ...(user && pass ? { auth: { user, pass } } : {}),
    });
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
    const transporter = this.createTransporter();
    const safeName = params.recipientName?.trim() || 'there';

    if (!transporter) {
      if (process.env.NODE_ENV !== 'production' && process.env.NODE_ENV !== 'test') {
        this.logger.log(
          `[Dev] SMTP_HOST not configured. Password reset link for ${params.to}: ${params.resetUrl}`,
        );
      }
      return;
    }

    const from =
      process.env.MAIL_FROM?.trim() ||
      process.env.SMTP_USER?.trim() ||
      'BisTech EMS <no-reply@bistech.io>';

    const escapedName = this.escapeHtml(safeName);
    const escapedUrl = this.escapeHtml(params.resetUrl);

    await transporter.sendMail({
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
  }
}
