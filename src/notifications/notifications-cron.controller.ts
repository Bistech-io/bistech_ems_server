import { timingSafeEqual } from 'node:crypto';
import {
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request } from 'express';
import { AUTH_CONSTANTS } from '../auth/auth.constants.js';
import { AuthService } from '../auth/auth.service.js';
import { NotificationsSchedulerService } from './notifications-scheduler.service.js';

@Controller('notifications/cron')
export class NotificationsCronController {
  constructor(
    private readonly schedulerService: NotificationsSchedulerService,
    private readonly authService: AuthService,
  ) {}

  private hasValidCronSecret(req: Request): boolean {
    const secret = process.env.CRON_SECRET?.trim();
    const authHeader = req.headers.authorization;
    if (!secret || !authHeader || !authHeader.startsWith('Bearer ')) {
      return false;
    }
    const token = authHeader.slice(7).trim();
    const expectedBuf = Buffer.from(secret);
    const actualBuf = Buffer.from(token);
    if (expectedBuf.length !== actualBuf.length) {
      return false;
    }
    return timingSafeEqual(actualBuf, expectedBuf);
  }

  private async authorizeCronOrSuperAdmin(req: Request): Promise<void> {
    if (this.hasValidCronSecret(req)) {
      return;
    }

    let token = req.cookies?.[AUTH_CONSTANTS.COOKIE_ACCESS_NAME];
    if (!token && req.headers.authorization?.startsWith('Bearer ')) {
      token = req.headers.authorization.slice(7).trim();
    }

    if (!token) {
      throw new UnauthorizedException({
        code: 'UNAUTHENTICATED',
        message: 'Authentication required',
      });
    }

    const payload = await this.authService.verifyAccessToken(token);
    const liveContext = await this.authService.resolveAccessContext(
      payload.sub,
      payload.orgId,
    );
    const roles = liveContext ? liveContext.roles : payload.roles;

    if (!roles.includes('super_admin')) {
      throw new ForbiddenException({
        code: 'FORBIDDEN',
        message: 'Only Super Admins or authorized cron runners can dispatch scheduled reminders',
      });
    }
  }

  @Get('dispatch')
  @HttpCode(HttpStatus.OK)
  async dispatchGet(@Req() req: Request) {
    await this.authorizeCronOrSuperAdmin(req);
    const data = await this.schedulerService.dispatchScheduledReminders();
    return {
      success: true,
      message: 'Scheduled notifications dispatched',
      data,
      meta: null,
    };
  }

  @Post('dispatch')
  @HttpCode(HttpStatus.OK)
  async dispatchPost(@Req() req: Request) {
    await this.authorizeCronOrSuperAdmin(req);
    const data = await this.schedulerService.dispatchScheduledReminders();
    return {
      success: true,
      message: 'Scheduled notifications dispatched',
      data,
      meta: null,
    };
  }
}
