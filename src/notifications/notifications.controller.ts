import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { z } from 'zod';
import { AuthGuard } from '../auth/auth.guard.js';
import {
  listNotificationsQuerySchema,
  unreadCountQuerySchema,
  updateNotificationPreferencesSchema,
} from './dto/notifications.dto.js';
import { NotificationsService } from './notifications.service.js';

const uuidParamSchema = z.string().uuid('id must be a valid UUID');

@Controller('notifications')
@UseGuards(AuthGuard)
export class NotificationsController {
  constructor(private readonly notificationsService: NotificationsService) {}

  @Get()
  async listNotifications(
    @Req() req: Request,
    @Query() rawQuery: Record<string, unknown>,
  ) {
    const parseResult = listNotificationsQuerySchema.safeParse(rawQuery);
    if (!parseResult.success) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        message: 'Validation failed',
        details: parseResult.error.issues.map((issue) => ({
          field: issue.path.join('.'),
          message: issue.message,
        })),
      });
    }

    const { items, meta } = await this.notificationsService.listNotifications(
      req.user!,
      parseResult.data,
    );

    return {
      success: true,
      message: 'Notifications retrieved',
      data: items,
      meta,
    };
  }

  @Get('unread-count')
  async getUnreadCount(
    @Req() req: Request,
    @Query() rawQuery: Record<string, unknown> = {},
  ) {
    const parseResult = unreadCountQuerySchema.safeParse(rawQuery);
    if (!parseResult.success) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        message: 'Validation failed',
        details: parseResult.error.issues.map((issue) => ({
          field: issue.path.join('.'),
          message: issue.message,
        })),
      });
    }

    const data = await this.notificationsService.getUnreadCount(
      req.user!,
      parseResult.data.workspaceVersion,
    );

    return {
      success: true,
      message: 'Unread notification count retrieved',
      data,
      meta: null,
    };
  }

  @Get('preferences')
  async getPreferences(@Req() req: Request) {
    const data = await this.notificationsService.getPreferences(req.user!);

    return {
      success: true,
      message: 'Notification preferences retrieved',
      data,
      meta: null,
    };
  }

  @Patch('preferences')
  async updatePreferences(@Req() req: Request, @Body() body: unknown) {
    const parseResult = updateNotificationPreferencesSchema.safeParse(body ?? {});
    if (!parseResult.success) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        message: 'Validation failed',
        details: parseResult.error.issues.map((issue) => ({
          field: issue.path.join('.'),
          message: issue.message,
        })),
      });
    }

    const data = await this.notificationsService.updatePreferences(req.user!, parseResult.data);

    return {
      success: true,
      message: 'Notification preferences updated',
      data,
      meta: null,
    };
  }

  @Patch(':id/read')
  async markAsRead(@Param('id') id: string, @Req() req: Request) {
    const parsedId = uuidParamSchema.safeParse(id);
    if (!parsedId.success) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        message: 'Validation failed',
        details: [{ field: 'id', message: parsedId.error.issues[0]?.message ?? 'Invalid UUID' }],
      });
    }

    const data = await this.notificationsService.markAsRead(parsedId.data, req.user!);

    return {
      success: true,
      message: 'Notification marked as read',
      data,
      meta: null,
    };
  }

  @Post('read-all')
  @HttpCode(HttpStatus.OK)
  async markAllAsRead(@Req() req: Request) {
    const data = await this.notificationsService.markAllAsRead(req.user!);

    return {
      success: true,
      message: 'All notifications marked as read',
      data,
      meta: null,
    };
  }
}
