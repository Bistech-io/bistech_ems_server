import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { AuthGuard } from '../auth/auth.guard.js';
import { parseId, parseInput } from '../common/utils/validation.util.js';
import {
  addDependencySchema,
  kanbanQuerySchema,
  moveTaskSchema,
  savePositionsSchema,
  taskGraphQuerySchema,
} from './dto/task-graph.dto.js';
import { TaskGraphService } from './task-graph.service.js';

const ok = <T>(message: string, data: T) => ({ success: true, message, data, meta: null });

/** Registered before TasksController, so /tasks/graph is not read as /tasks/:id. */
@Controller('tasks')
@UseGuards(AuthGuard)
export class TaskGraphController {
  constructor(private readonly graphService: TaskGraphService) {}

  @Get('graph')
  async getGraph(@Query() query: unknown, @Req() req: Request) {
    const data = await this.graphService.getGraph(
      req.user!,
      parseInput(taskGraphQuerySchema, query),
    );
    return ok('Task board retrieved', data);
  }

  @Get('kanban')
  async getKanban(@Query() query: unknown, @Req() req: Request) {
    const data = await this.graphService.getKanban(req.user!, parseInput(kanbanQuerySchema, query));
    return ok('Tasks retrieved', data);
  }

  @Put('graph/positions')
  async savePositions(@Body() body: unknown, @Req() req: Request) {
    const data = await this.graphService.savePositions(
      parseInput(savePositionsSchema, body),
      req.user!,
    );
    return ok('Card positions saved', data);
  }

  @Patch(':id/status')
  async moveTask(@Param('id') id: string, @Body() body: unknown, @Req() req: Request) {
    const data = await this.graphService.moveTask(
      parseId(id),
      parseInput(moveTaskSchema, body),
      req.user!,
    );
    return ok('Task status updated', data);
  }

  @Delete(':id/assignees/:employeeId')
  async removeAssignee(
    @Param('id') id: string,
    @Param('employeeId') employeeId: string,
    @Req() req: Request,
  ) {
    const data = await this.graphService.removeAssignee(
      parseId(id),
      parseId(employeeId, 'employeeId'),
      req.user!,
    );
    return ok('Person removed from task', data);
  }

  @Post(':id/dependencies')
  @HttpCode(HttpStatus.CREATED)
  async addDependency(@Param('id') id: string, @Body() body: unknown, @Req() req: Request) {
    const data = await this.graphService.addDependency(
      parseId(id),
      parseInput(addDependencySchema, body),
      req.user!,
    );
    return ok('Tickets linked', data);
  }

  @Delete(':id/dependencies/:blockerId')
  async removeDependency(
    @Param('id') id: string,
    @Param('blockerId') blockerId: string,
    @Req() req: Request,
  ) {
    const data = await this.graphService.removeDependency(
      parseId(id),
      parseId(blockerId, 'blockerId'),
      req.user!,
    );
    return ok('Link removed', data);
  }
}
