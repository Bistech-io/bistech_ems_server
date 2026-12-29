import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { DatabaseModule } from '../database/database.module.js';
import { GuestAccountsController } from './guest-accounts.controller.js';
import { GuestAccountsService } from './guest-accounts.service.js';
import { UsersController } from './users.controller.js';
import { UsersService } from './users.service.js';

@Module({
  imports: [DatabaseModule, AuthModule],
  controllers: [UsersController, GuestAccountsController],
  providers: [UsersService, GuestAccountsService],
  exports: [UsersService],
})
export class UsersModule {}
