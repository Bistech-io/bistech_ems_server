import { Module } from '@nestjs/common';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { DatabaseModule } from './database/database.module.js';
import { MailModule } from './common/mail/mail.module.js';
import { AuthModule } from './auth/auth.module.js';
import { DepartmentsModule } from './departments/departments.module.js';
import { EmployeesModule } from './employees/employees.module.js';
import { AttendanceModule } from './attendance/index.js';
import { DashboardModule } from './dashboard/index.js';
import { OrganizationModule } from './organization/organization.module.js';
import { UsersModule } from './users/index.js';
import { TasksModule } from './tasks/index.js';
import { ProjectsModule } from './projects/index.js';
import { TeamsModule } from './teams/index.js';
import { FeedbackModule } from './feedback/index.js';
import { FoodMenusModule } from './food-menus/index.js';
import { NotificationsModule } from './notifications/index.js';
import { RemoteWorkspaceModule } from './remote-workspace/index.js';

@Module({
  imports: [
    DatabaseModule,
    MailModule,
    AuthModule,
    DepartmentsModule,
    EmployeesModule,
    AttendanceModule,
    DashboardModule,
    OrganizationModule,
    UsersModule,
    TasksModule,
    ProjectsModule,
    TeamsModule,
    FeedbackModule,
    FoodMenusModule,
    NotificationsModule,
    RemoteWorkspaceModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
