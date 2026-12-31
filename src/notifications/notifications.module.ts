import { Global, Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { DatabaseModule } from '../database/database.module.js';
import { RemoteWorkspaceModule } from '../remote-workspace/index.js';
import { NotificationsCronController } from './notifications-cron.controller.js';
import { NotificationsController } from './notifications.controller.js';
import { NotificationsSchedulerService } from './notifications-scheduler.service.js';
import { NotificationsService } from './notifications.service.js';

@Global()
@Module({
  imports: [DatabaseModule, AuthModule, RemoteWorkspaceModule],
  controllers: [NotificationsController, NotificationsCronController],
  providers: [NotificationsService, NotificationsSchedulerService],
  exports: [NotificationsService, NotificationsSchedulerService],
})
export class NotificationsModule {}
