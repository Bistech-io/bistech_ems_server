import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Patch,
  Post,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { AuthGuard } from '../auth/auth.guard.js';
import {
  putRemoteAvatarSchema,
  putRemoteNoteSchema,
  putRemoteTalkSchema,
  updateRemoteStatusSchema,
} from './dto/remote-workspace.dto.js';
import { RemoteWorkspaceService } from './remote-workspace.service.js';

function throwValidationError(issues: ReadonlyArray<{ path: PropertyKey[]; message: string }>): never {
  throw new BadRequestException({
    code: 'VALIDATION_ERROR',
    message: 'Validation failed',
    details: issues.map((issue) => ({
      field: issue.path.map(String).join('.') || 'body',
      message: issue.message,
    })),
  });
}

@Controller('remote-workspace')
@UseGuards(AuthGuard)
export class RemoteWorkspaceController {
  constructor(private readonly remoteWorkspaceService: RemoteWorkspaceService) {}

  @Get('board')
  async getBoard(@Req() req: Request) {
    const data = await this.remoteWorkspaceService.getBoardSnapshot(req.user!.organizationId);
    return {
      success: true,
      message: 'Remote workspace board retrieved',
      data,
      meta: null,
    };
  }

  @Post('desk')
  @HttpCode(HttpStatus.OK)
  async reserveDesk(@Req() req: Request) {
    const data = await this.remoteWorkspaceService.reserveDesk(req.user!);
    return {
      success: true,
      message: 'Remote desk reserved',
      data,
      meta: null,
    };
  }

  @Delete('desk')
  @HttpCode(HttpStatus.OK)
  async releaseDesk(@Req() req: Request) {
    const data = await this.remoteWorkspaceService.releaseDesk(req.user!);
    return {
      success: true,
      message: 'Remote desk released',
      data,
      meta: null,
    };
  }

  @Patch('status')
  async updateStatus(@Req() req: Request, @Body() body: unknown) {
    const parseResult = updateRemoteStatusSchema.safeParse(body ?? {});
    if (!parseResult.success) {
      throwValidationError(parseResult.error.issues);
    }

    const data = await this.remoteWorkspaceService.updateStatus(req.user!, parseResult.data);
    return {
      success: true,
      message: 'Remote desk status updated',
      data,
      meta: null,
    };
  }

  @Put('talk')
  async putTalk(@Req() req: Request, @Body() body: unknown) {
    const parseResult = putRemoteTalkSchema.safeParse(body ?? {});
    if (!parseResult.success) {
      throwValidationError(parseResult.error.issues);
    }

    const data = await this.remoteWorkspaceService.putTalk(req.user!, parseResult.data);
    return {
      success: true,
      message: 'Talk bubble updated',
      data,
      meta: null,
    };
  }

  @Delete('talk')
  @HttpCode(HttpStatus.OK)
  async clearTalk(@Req() req: Request) {
    const data = await this.remoteWorkspaceService.clearTalk(req.user!);
    return {
      success: true,
      message: 'Talk bubble cleared',
      data,
      meta: null,
    };
  }

  @Put('note')
  async putNote(@Req() req: Request, @Body() body: unknown) {
    const parseResult = putRemoteNoteSchema.safeParse(body ?? {});
    if (!parseResult.success) {
      throwValidationError(parseResult.error.issues);
    }

    const data = await this.remoteWorkspaceService.putNote(req.user!, parseResult.data);
    return {
      success: true,
      message: 'Desk note saved',
      data,
      meta: null,
    };
  }

  @Delete('note')
  @HttpCode(HttpStatus.OK)
  async clearNote(@Req() req: Request) {
    const data = await this.remoteWorkspaceService.clearNote(req.user!);
    return {
      success: true,
      message: 'Desk note cleared',
      data,
      meta: null,
    };
  }

  @Get('avatar')
  async getAvatar(@Req() req: Request) {
    const data = await this.remoteWorkspaceService.getAvatar(req.user!);
    return {
      success: true,
      message: 'Avatar preference retrieved',
      data,
      meta: null,
    };
  }

  @Put('avatar')
  async putAvatar(@Req() req: Request, @Body() body: unknown) {
    const parseResult = putRemoteAvatarSchema.safeParse(body ?? {});
    if (!parseResult.success) {
      throwValidationError(parseResult.error.issues);
    }

    const data = await this.remoteWorkspaceService.putAvatar(req.user!, parseResult.data);
    return {
      success: true,
      message: 'Avatar preference saved',
      data,
      meta: null,
    };
  }
}
