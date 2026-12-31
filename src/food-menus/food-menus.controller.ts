import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { AuthGuard } from '../auth/auth.guard.js';
import { parseId, parseInput } from '../common/utils/validation.util.js';
import { createFoodMenuSchema, updateFoodMenuSchema } from './dto/food-menu.dto.js';
import { FoodMenusService } from './food-menus.service.js';

@Controller('food-menus')
@UseGuards(AuthGuard)
export class FoodMenusController {
  constructor(private readonly foodMenusService: FoodMenusService) {}

  @Get()
  async list(@Req() req: Request) {
    const data = await this.foodMenusService.listCurrent(req.user!);
    return { success: true, message: 'Food menus retrieved', data, meta: null };
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  async create(@Body() body: unknown, @Req() req: Request) {
    const data = await this.foodMenusService.create(
      parseInput(createFoodMenuSchema, body),
      req.user!,
    );
    return { success: true, message: 'Food menu announced', data, meta: null };
  }

  @Put(':id')
  async update(@Param('id') id: string, @Body() body: unknown, @Req() req: Request) {
    const data = await this.foodMenusService.update(
      parseId(id),
      parseInput(updateFoodMenuSchema, body),
      req.user!,
    );
    return { success: true, message: 'Food menu updated', data, meta: null };
  }

  @Delete(':id')
  async remove(@Param('id') id: string, @Req() req: Request) {
    const data = await this.foodMenusService.remove(parseId(id), req.user!);
    return { success: true, message: 'Food menu removed', data, meta: null };
  }
}
