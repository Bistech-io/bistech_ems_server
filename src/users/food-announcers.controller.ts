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
import type { z } from 'zod';
import { AuthGuard } from '../auth/auth.guard.js';
import { assignFoodAnnouncerSchema } from './dto/food-announcer.dto.js';
import { FoodAnnouncersService } from './food-announcers.service.js';

function parseTarget(input: unknown): z.infer<typeof assignFoodAnnouncerSchema> {
  const parseResult = assignFoodAnnouncerSchema.safeParse(input);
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
  return parseResult.data;
}

@Controller('users/food-announcers')
@UseGuards(AuthGuard)
export class FoodAnnouncersController {
  constructor(private readonly foodAnnouncersService: FoodAnnouncersService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  async assign(@Body() body: unknown, @Req() req: Request) {
    const data = await this.foodAnnouncersService.assign(parseTarget(body).userId, req.user!);

    return {
      success: true,
      message: 'Food Announcer role assigned successfully',
      data,
      meta: null,
    };
  }

  @Delete(':userId')
  async deactivate(@Param('userId') userId: string, @Req() req: Request) {
    const data = await this.foodAnnouncersService.deactivate(
      parseTarget({ userId }).userId,
      req.user!,
    );

    return {
      success: true,
      message: 'Food Announcer role deactivated successfully',
      data,
      meta: null,
    };
  }
}
