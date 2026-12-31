import { Body, Controller, Get, Param, Patch, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { AuthGuard } from '../auth/auth.guard.js';
import { parseId, parseInput } from '../common/utils/validation.util.js';
import { updateProjectSchema } from './dto/project.dto.js';
import { ProjectsService } from './projects.service.js';

@Controller('projects')
@UseGuards(AuthGuard)
export class ProjectsController {
  constructor(private readonly projectsService: ProjectsService) {}

  @Get()
  async listProjects(@Req() req: Request) {
    const data = await this.projectsService.listProjects(req.user!);
    return { success: true, message: 'Projects retrieved', data, meta: null };
  }

  @Patch(':id')
  async updateProject(@Param('id') id: string, @Body() body: unknown, @Req() req: Request) {
    const data = await this.projectsService.updateProject(
      parseId(id),
      parseInput(updateProjectSchema, body),
      req.user!,
    );
    return { success: true, message: 'Project updated', data, meta: null };
  }
}
