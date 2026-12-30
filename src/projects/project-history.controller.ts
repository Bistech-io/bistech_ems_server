import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { AuthGuard } from '../auth/auth.guard.js';
import { parseId, parseInput } from '../common/utils/validation.util.js';
import { handoverSchema, listHistoryQuerySchema } from './dto/project-history.dto.js';
import { ProjectHistoryService } from './project-history.service.js';

@Controller('projects')
@UseGuards(AuthGuard)
export class ProjectHistoryController {
  constructor(private readonly historyService: ProjectHistoryService) {}

  @Get('history')
  async listHistory(@Query() query: unknown, @Req() req: Request) {
    const { items, meta } = await this.historyService.listHistory(
      req.user!,
      parseInput(listHistoryQuerySchema, query),
    );
    return { success: true, message: 'Project history retrieved', data: items, meta };
  }

  @Get('history/:id')
  async getHistory(@Param('id') id: string, @Req() req: Request) {
    const data = await this.historyService.getHistory(parseId(id), req.user!);
    return { success: true, message: 'Finished project retrieved', data, meta: null };
  }

  @Post(':id/handover')
  @HttpCode(HttpStatus.OK)
  async handOver(@Param('id') id: string, @Body() body: unknown, @Req() req: Request) {
    const data = await this.historyService.handOver(
      parseId(id),
      parseInput(handoverSchema, body),
      req.user!,
    );
    return { success: true, message: 'Project handed over', data, meta: null };
  }

  @Delete(':id')
  async moveToHistory(@Param('id') id: string, @Req() req: Request) {
    const data = await this.historyService.moveToHistory(parseId(id), req.user!);
    return { success: true, message: 'Project moved to history', data, meta: null };
  }
}
