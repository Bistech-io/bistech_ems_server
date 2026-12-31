import { Injectable, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';
import { buildPoolConfig } from './pool.config.js';

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  private readonly pool: Pool;

  constructor() {
    const isStrictProd =
      process.env.NODE_ENV === 'production' && process.env.SKIP_ENV_VALIDATION !== 'true';
    const configuredUrl = process.env.DATABASE_URL?.trim();

    if (isStrictProd && !configuredUrl) {
      throw new Error('Missing DATABASE_URL in production environment.');
    }

    const connectionString =
      configuredUrl || 'postgresql://ems_app:postgres@localhost:5432/ems?schema=public';
    const pool = new Pool(buildPoolConfig(connectionString));
    const adapter = new PrismaPg(pool);
    super({ adapter });
    this.pool = pool;
  }

  async onModuleInit() {
    await this.$connect();
  }

  async onModuleDestroy() {
    await this.$disconnect();
    await this.pool.end();
  }
}
