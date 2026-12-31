import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { DatabaseModule } from '../database/database.module.js';
import { FoodMenusController } from './food-menus.controller.js';
import { FoodMenusService } from './food-menus.service.js';

@Module({
  imports: [DatabaseModule, AuthModule],
  controllers: [FoodMenusController],
  providers: [FoodMenusService],
})
export class FoodMenusModule {}
