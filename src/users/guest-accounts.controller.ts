import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { z } from 'zod';
import { AuthGuard } from '../auth/auth.guard.js';
import { createGuestAccountSchema } from './dto/guest-account.dto.js';
import { GuestAccountsService } from './guest-accounts.service.js';

const uuidParamSchema = z.string().uuid('id must be a valid UUID');

@Controller('users/guests')
@UseGuards(AuthGuard)
export class GuestAccountsController {
  constructor(private readonly guestAccountsService: GuestAccountsService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  async createGuest(@Body() body: unknown, @Req() req: Request) {
    const parseResult = createGuestAccountSchema.safeParse(body);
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

    const data = await this.guestAccountsService.createGuest(parseResult.data, req.user!);

    return {
      success: true,
      message: 'Guest account created successfully',
      data,
      meta: null,
    };
  }

  @Delete(':id')
  async deleteGuest(@Param('id') id: string, @Req() req: Request) {
    const idCheck = uuidParamSchema.safeParse(id);
    if (!idCheck.success) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        message: 'Validation failed',
        details: [{ field: 'id', message: 'id must be a valid UUID' }],
      });
    }

    const data = await this.guestAccountsService.deleteGuest(idCheck.data, req.user!);

    return {
      success: true,
      message: 'Guest account deleted successfully',
      data,
      meta: null,
    };
  }
}
