import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { DatabaseModule } from '../database/database.module.js';
import { AssignmentsController } from './assignments.controller.js';
import { CommentsController } from './comments.controller.js';
import { SubTasksController } from './sub-tasks.controller.js';
import { SubTasksService } from './sub-tasks.service.js';
import { SubmissionsController } from './submissions.controller.js';
import { TasksWorkflowService } from './tasks-workflow.service.js';
import { TaskGraphController } from './task-graph.controller.js';
import { TaskGraphService } from './task-graph.service.js';
import { TasksController } from './tasks.controller.js';
import { TasksRepository } from './tasks.repository.js';
import { TasksService } from './tasks.service.js';

@Module({
  imports: [DatabaseModule, AuthModule],
  controllers: [
    TaskGraphController,
    TasksController,
    AssignmentsController,
    SubmissionsController,
    CommentsController,
    SubTasksController,
  ],
  providers: [TasksRepository, TasksService, TasksWorkflowService, SubTasksService, TaskGraphService],
  exports: [TasksService, TasksWorkflowService, SubTasksService, TaskGraphService],
})
export class TasksModule {}
