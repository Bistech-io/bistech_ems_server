import { afterEach, describe, expect, it, vi } from 'vitest';
import nodemailer from 'nodemailer';
import { MailService } from './mail.service.js';

const { sendMailMock, createTransportMock } = vi.hoisted(() => {
  const sendMail = vi.fn();
  const createTransport = vi.fn(() => ({
    sendMail,
  }));
  return { sendMailMock: sendMail, createTransportMock: createTransport };
});

vi.mock('nodemailer', () => ({
  default: {
    createTransport: createTransportMock,
  },
}));

describe('MailService (Gmail SMTP via Nodemailer)', () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...originalEnv };
    sendMailMock.mockReset();
    createTransportMock.mockClear();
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

  it('skips sending in non-production and fails fast in production when SMTP_USER or SMTP_PASS is missing', async () => {
    delete process.env.SMTP_USER;
    delete process.env.SMTP_PASS;
    process.env.NODE_ENV = 'test';
    const service = new MailService();

    await service.sendPasswordResetOtpEmail({
      to: 'siam.bistech@gmail.com',
      recipientName: 'Siam',
      otp: '482910',
    });

    expect(createTransportMock).not.toHaveBeenCalled();
    expect(sendMailMock).not.toHaveBeenCalled();

    process.env.NODE_ENV = 'production';
    await expect(
      service.sendPasswordResetOtpEmail({
        to: 'siam.bistech@gmail.com',
        recipientName: 'Siam',
        otp: '482910',
      }),
    ).rejects.toThrow('Email delivery is not configured: missing SMTP_USER, SMTP_PASS');

    process.env.SMTP_USER = 'siam.bistech@gmail.com';
    await expect(
      service.sendPasswordResetOtpEmail({
        to: 'siam.bistech@gmail.com',
        recipientName: 'Siam',
        otp: '482910',
      }),
    ).rejects.toThrow('Email delivery is not configured: missing SMTP_PASS');
  });

  it('sends OTP and reset emails via Gmail SMTP with quote/space normalization and surfaces transport errors', async () => {
    process.env.SMTP_USER = '"siam.bistech@gmail.com"';
    process.env.SMTP_PASS = '"abcd efgh ijkl mnop"';
    delete process.env.MAIL_FROM;

    sendMailMock.mockResolvedValueOnce({ messageId: '<otp-msg-1@gmail.com>' });
    const service = new MailService();

    await service.sendPasswordResetOtpEmail({
      to: 'user@example.com',
      recipientName: 'Ashik',
      otp: '482910',
      expiresInMinutes: 5,
    });

    expect(nodemailer.createTransport).toHaveBeenCalledWith({
      host: 'smtp.gmail.com',
      port: 465,
      secure: true,
      auth: {
        user: 'siam.bistech@gmail.com',
        pass: 'abcdefghijklmnop',
      },
    });
    const transportOpts = createTransportMock.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(transportOpts).not.toHaveProperty('pool');

    expect(sendMailMock).toHaveBeenCalledWith(
      expect.objectContaining({
        from: 'BisTech EMS <siam.bistech@gmail.com>',
        to: 'user@example.com',
        subject: 'Your BisTech EMS password reset code',
        text: expect.stringContaining('482910'),
        html: expect.stringContaining('482910'),
      }),
    );

    process.env.MAIL_FROM = '"BisTech Security <noreply@bistech.io>"';
    sendMailMock.mockResolvedValueOnce({ messageId: '<reset-msg-2@gmail.com>' });
    await service.sendPasswordResetEmail({
      to: 'user@example.com',
      recipientName: 'Ashik',
      resetUrl: 'https://ems.bistech.io/reset-password?token=rawtok',
    });

    expect(sendMailMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        from: 'BisTech Security <noreply@bistech.io>',
        to: 'user@example.com',
        subject: 'Reset your BisTech EMS password',
        text: expect.stringContaining('https://ems.bistech.io/reset-password?token=rawtok'),
        html: expect.stringContaining('https://ems.bistech.io/reset-password?token=rawtok'),
      }),
    );

    sendMailMock.mockRejectedValueOnce(
      Object.assign(new Error('Invalid login: 535-5.7.8 Username and Password not accepted'), {
        code: 'EAUTH',
      }),
    );

    await expect(
      service.sendPasswordResetOtpEmail({
        to: 'other@example.com',
        recipientName: 'Other',
        otp: '123456',
      }),
    ).rejects.toThrow('SMTP email failed (EAUTH): Invalid login');
  });

  it('sends welcome onboarding and security alert emails best-effort without throwing on SMTP failures', async () => {
    process.env.SMTP_USER = 'siam.bistech@gmail.com';
    process.env.SMTP_PASS = 'abcdefghijklmnop';
    process.env.FRONTEND_URL = 'https://ems.bistech.io';

    sendMailMock.mockResolvedValueOnce({ messageId: '<welcome-1@gmail.com>' });
    const service = new MailService();

    await service.sendWelcomeOnboardingEmail({
      to: 'new.hire@bistech.io',
      recipientName: 'Tariq Hasan',
      username: 'tariq.hasan',
      employeeCode: 'BST-0042',
      departmentName: 'Engineering',
      designationTitle: 'Backend Engineer',
    });

    expect(sendMailMock).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'new.hire@bistech.io',
        subject: 'Welcome to BisTech EMS',
        html: expect.stringContaining('BST-0042'),
      }),
    );

    // Best-effort alerts swallow SMTP failures rather than aborting caller flows
    sendMailMock.mockRejectedValueOnce(new Error('SMTP down'));
    await expect(
      service.sendSecurityAlertEmail({
        to: 'user@bistech.io',
        recipientName: 'Nadia',
        subject: 'Security Alert',
        heading: 'Password Changed',
        summary: 'Your password was updated.',
      }),
    ).resolves.toBeUndefined();
  });
});
