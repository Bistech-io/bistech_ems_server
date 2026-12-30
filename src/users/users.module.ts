import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { DatabaseModule } from '../database/database.module.js';
import { FoodAnnouncersController } from './food-announcers.controller.js';
import { FoodAnnouncersService } from './food-announcers.service.js';
import { GuestAccountsController } from './guest-accounts.controller.js';
import { GuestAccountsService } from './guest-accounts.service.js';
import { UsersController } from './users.controller.js';
import { UsersService } from './users.service.js';

@Module({
  imports: [DatabaseModule, AuthModule],
  controllers: [UsersController, GuestAccountsController, FoodAnnouncersController],
  providers: [UsersService, GuestAccountsService, FoodAnnouncersService],
  exports: [UsersService],
})
export class UsersModule {}
