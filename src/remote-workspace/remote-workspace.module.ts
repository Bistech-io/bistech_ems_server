import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { DatabaseModule } from '../database/database.module.js';
import { RemoteWorkspaceController } from './remote-workspace.controller.js';
import { RemoteWorkspaceService } from './remote-workspace.service.js';

@Module({
  imports: [DatabaseModule, AuthModule],
  controllers: [RemoteWorkspaceController],
  providers: [RemoteWorkspaceService],
  exports: [RemoteWorkspaceService],
})
export class RemoteWorkspaceModule {}
