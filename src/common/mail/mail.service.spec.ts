import { afterEach, describe, expect, it, vi } from 'vitest';
import { MailService } from './mail.service.js';

const sendMock = vi.fn();

vi.mock('resend', () => ({
  Resend: vi.fn().mockImplementation(function MockResend() {
    return {
      emails: {
        send: sendMock,
      },
    };
  }),
}));

describe('MailService (Resend)', () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...originalEnv };
    sendMock.mockReset();
  });

  it('builds password reset URL cleanly from FRONTEND_URL including schemeless values', () => {
    process.env.FRONTEND_URL = 'https://ems.bistech.io/';
    const service = new MailService();
    expect(service.buildPasswordResetUrl('abc123')).toBe(
      'https://ems.bistech.io/reset-password?token=abc123',
    );

    process.env.FRONTEND_URL = '"ems.bistech.io"';
    expect(service.buildPasswordResetUrl('abc123')).toBe(
      'https://ems.bistech.io/reset-password?token=abc123',
    );
  });

  it('skips sending in non-production and throws in production when RESEND_API_KEY is missing', async () => {
    delete process.env.RESEND_API_KEY;
    process.env.NODE_ENV = 'test';
    const service = new MailService();

    await service.sendPasswordResetEmail({
      to: 'siam.bistech@gmail.com',
      recipientName: 'Siam',
      resetUrl: 'https://ems.bistech.io/reset-password?token=abc123',
    });

    expect(sendMock).not.toHaveBeenCalled();

    process.env.NODE_ENV = 'production';
    await expect(
      service.sendPasswordResetEmail({
        to: 'siam.bistech@gmail.com',
        recipientName: 'Siam',
        resetUrl: 'https://ems.bistech.io/reset-password?token=abc123',
      }),
    ).rejects.toThrow('Email delivery is not configured: RESEND_API_KEY is missing');
  });

  it('sends password reset email via Resend SDK when configured and surfaces API errors', async () => {
    process.env.RESEND_API_KEY = 're_test_key';
    process.env.MAIL_FROM = 'onboarding@resend.dev';

    sendMock.mockResolvedValueOnce({ data: { id: 'email-123' }, error: null });
    const service = new MailService();

    await service.sendPasswordResetEmail({
      to: 'siam.bistech@gmail.com',
      recipientName: 'Siam',
      resetUrl: 'https://ems.bistech.io/reset-password?token=rawtok',
    });

    expect(sendMock).toHaveBeenCalledWith(
      expect.objectContaining({
        from: 'onboarding@resend.dev',
        to: 'siam.bistech@gmail.com',
        subject: 'Reset your BisTech EMS password',
        html: expect.stringContaining('https://ems.bistech.io/reset-password?token=rawtok'),
      }),
    );

    sendMock.mockResolvedValueOnce({ data: { id: 'otp-email-456' }, error: null });
    await service.sendPasswordResetOtpEmail({
      to: 'siam.bistech@gmail.com',
      recipientName: 'Siam',
      otp: '482910',
      expiresInMinutes: 5,
    });

    expect(sendMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        from: 'onboarding@resend.dev',
        to: 'siam.bistech@gmail.com',
        subject: 'Your BisTech EMS password reset code',
        text: expect.stringContaining('482910'),
        html: expect.stringContaining('482910'),
      }),
    );

    sendMock.mockResolvedValueOnce({
      data: null,
      error: { name: 'validation_error', message: 'Domain not verified' },
    });

    await expect(
      service.sendPasswordResetEmail({
        to: 'other@example.com',
        recipientName: 'Other',
        resetUrl: 'https://ems.bistech.io/reset-password?token=rawtok2',
      }),
    ).rejects.toThrow('Resend email failed (validation_error): Domain not verified');
  });
});
