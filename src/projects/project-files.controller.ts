import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Put,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { AuthGuard } from '../auth/auth.guard.js';
import { parseId, parseInput } from '../common/utils/validation.util.js';
import { ProjectFilesService } from './project-files.service.js';

const flag = z
  .enum(['true', 'false'])
  .optional()
  .transform((value) => value === 'true');
const importQuerySchema = z.object({ dryRun: flag });
const replaceQuerySchema = z.object({ dryRun: flag, force: flag });

@Controller('projects')
@UseGuards(AuthGuard)
export class ProjectFilesController {
  constructor(private readonly filesService: ProjectFilesService) {}

  @Get('import-template')
  async getTemplate(@Query('departmentId') departmentId: unknown, @Req() req: Request) {
    const data = await this.filesService.getTemplate(
      parseId(departmentId, 'departmentId'),
      req.user!,
    );
    return { success: true, message: 'Instructions retrieved', data, meta: null };
  }

  @Post('import')
  @HttpCode(HttpStatus.CREATED)
  async importProject(
    @Query() query: unknown,
    @Body() body: unknown,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    const { dryRun } = parseInput(importQuerySchema, query);
    const data = await this.filesService.importProject(body, req.user!, {
      dryRun,
      idempotencyKey:
        idempotencyKey === undefined ? undefined : parseId(idempotencyKey, 'Idempotency-Key'),
    });
    if (dryRun) res.status(HttpStatus.OK);
    return {
      success: true,
      message: dryRun ? 'The file is correct' : 'Project created',
      data,
      meta: null,
    };
  }

  @Get(':id/export')
  async exportProject(@Param('id') id: string, @Req() req: Request) {
    const data = await this.filesService.exportProject(parseId(id), req.user!);
    return { success: true, message: 'Tickets exported', data, meta: null };
  }

  @Put(':id/tickets')
  async replaceTickets(
    @Param('id') id: string,
    @Query() query: unknown,
    @Body() body: unknown,
    @Req() req: Request,
  ) {
    const options = parseInput(replaceQuerySchema, query);
    const data = await this.filesService.replaceTickets(parseId(id), body, req.user!, options);
    return {
      success: true,
      message: options.dryRun ? 'Preview ready' : 'Tickets replaced',
      data,
      meta: null,
    };
  }
}
