import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { DatabaseModule } from '../database/database.module.js';
import { TasksModule } from '../tasks/index.js';
import { ProjectFilesController } from './project-files.controller.js';
import { ProjectFilesService } from './project-files.service.js';
import { ProjectHistoryController } from './project-history.controller.js';
import { ProjectHistoryService } from './project-history.service.js';
import { ProjectsController } from './projects.controller.js';
import { ProjectsService } from './projects.service.js';

@Module({
  imports: [DatabaseModule, AuthModule, TasksModule],
  controllers: [ProjectFilesController, ProjectHistoryController, ProjectsController],
  providers: [ProjectsService, ProjectFilesService, ProjectHistoryService],
  exports: [ProjectsService],
})
export class ProjectsModule {}
