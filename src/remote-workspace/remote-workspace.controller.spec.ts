import { BadRequestException, ConflictException, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Request } from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { AuthGuard, type AuthenticatedUser } from '../auth/auth.guard.js';
import { HttpExceptionFilter } from '../common/filters/http-exception.filter.js';
import { RemoteWorkspaceController } from './remote-workspace.controller.js';
import { RemoteWorkspaceService } from './remote-workspace.service.js';

const USER: AuthenticatedUser = {
  userId: '22222222-2222-2222-2222-222222222222',
  organizationId: '11111111-1111-1111-1111-111111111111',
  sessionId: 'sess-1',
  roles: ['employee'],
};

describe('RemoteWorkspaceController', () => {
  it('delegates board, desk lifecycle, status, talk, note, and avatar routes cleanly', async () => {
    const putTalk = vi.fn().mockResolvedValue({ desk: { talkText: 'Hello' }, version: 5 });
    const putNote = vi.fn().mockResolvedValue({ desk: { note: 'Deploy' }, version: 7 });
    const service = {
      getBoardSnapshot: vi.fn().mockResolvedValue({ version: 1, desks: [], zones: [] }),
      reserveDesk: vi.fn().mockResolvedValue({ desk: { employeeId: 'e1' }, version: 2 }),
      releaseDesk: vi.fn().mockResolvedValue({ desk: null, version: 3 }),
      updateStatus: vi.fn().mockResolvedValue({ desk: { status: 'brb' }, version: 4 }),
      putTalk,
      clearTalk: vi.fn().mockResolvedValue({ desk: { talkText: null }, version: 6 }),
      putNote,
      clearNote: vi.fn().mockResolvedValue({ desk: { note: null }, version: 8 }),
      getAvatar: vi.fn().mockResolvedValue({ genderSet: 'male' }),
      putAvatar: vi.fn().mockResolvedValue({ avatar: { genderSet: 'female' }, desk: null, version: 8 }),
    } as unknown as RemoteWorkspaceService;

    const controller = new RemoteWorkspaceController(service);
    const req = { user: USER } as Request;

    expect((await controller.getBoard(req)).data).toMatchObject({ version: 1 });
    expect((await controller.reserveDesk(req)).data).toMatchObject({ version: 2 });
    expect((await controller.releaseDesk(req)).data).toMatchObject({ desk: null, version: 3 });
    expect(
      (await controller.updateStatus(req, { status: 'brb', brbMinutes: 10 })).data,
    ).toMatchObject({ version: 4 });
    expect(
      (await controller.putTalk(req, { text: 'Line 1\nLine 2', minutes: 5 })).data,
    ).toMatchObject({ version: 5 });
    expect(putTalk).toHaveBeenCalledWith(USER, { text: 'Line 1 Line 2', minutes: 5 });
    expect((await controller.clearTalk(req)).data).toMatchObject({ version: 6 });
    expect(
      (await controller.putNote(req, { text: 'Note\nbody', expiresIn: 'shift_end' })).data,
    ).toMatchObject({ version: 7 });
    expect(putNote).toHaveBeenCalledWith(USER, {
      text: 'Note body',
      expiresIn: 'shift_end',
    });
    expect((await controller.clearNote(req)).data).toMatchObject({ version: 8 });
    expect((await controller.getAvatar(req)).data).toMatchObject({ genderSet: 'male' });
    expect(
      (
        await controller.putAvatar(req, {
          genderSet: 'female',
          hairStyle: 'female_long',
          hairColor: 'black',
          headCovering: 'hijab',
          dressStyle: 'abaya',
          dressColor: 'navy',
          deskItems: ['clock', 'notebook_stack'],
        })
      ).data,
    ).toMatchObject({ version: 8 });
  });

  it('rejects invalid payloads with BadRequestException', async () => {
    const controller = new RemoteWorkspaceController({} as RemoteWorkspaceService);
    const req = { user: USER } as Request;

    await expect(controller.updateStatus(req, { status: 'brb' })).rejects.toThrow(
      BadRequestException,
    );
    await expect(
      controller.updateStatus(req, { status: 'active', brbMinutes: 5 }),
    ).rejects.toThrow(BadRequestException);
    await expect(
      controller.putTalk(req, { text: 'Hello', minutes: 20 }),
    ).rejects.toThrow(BadRequestException);
    await expect(
      controller.putTalk(req, { text: 'a'.repeat(81), minutes: 5 }),
    ).rejects.toThrow(BadRequestException);
    await expect(
      controller.putAvatar(req, {
        genderSet: 'male',
        hairStyle: 'female_long',
        hairColor: 'black',
        headCovering: 'none',
        dressStyle: 'shirt',
        dressColor: 'navy',
        deskItems: [],
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('exposes /api/v1/remote-workspace HTTP routes with proper status codes and HttpExceptionFilter envelopes', async () => {
    const service = {
      getBoardSnapshot: vi.fn().mockResolvedValue({
        version: 1,
        serverNow: '2026-12-12T06:00:00.000Z',
        shift: { start: '10:00', end: '18:30', timezone: 'Asia/Dhaka' },
        zones: [],
        desks: [],
      }),
      reserveDesk: vi.fn().mockRejectedValue(
        new ConflictException({
          code: 'CHECK_IN_REQUIRED',
          message: 'Check in to EMS attendance for today before reserving a remote desk.',
        }),
      ),
    } as unknown as RemoteWorkspaceService;

    const mockGuard: CanActivate = {
      canActivate(ctx: ExecutionContext) {
        ctx.switchToHttp().getRequest<Request>().user = USER;
        return true;
      },
    };

    const moduleRef = await Test.createTestingModule({
      controllers: [RemoteWorkspaceController],
      providers: [{ provide: RemoteWorkspaceService, useValue: service }],
    })
      .overrideGuard(AuthGuard)
      .useValue(mockGuard)
      .compile();

    const app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api/v1');
    app.useGlobalFilters(new HttpExceptionFilter());
    await app.init();

    try {
      const boardRes = await request(app.getHttpServer())
        .get('/api/v1/remote-workspace/board')
        .expect(200);
      expect(boardRes.body.success).toBe(true);
      expect(boardRes.body.data.version).toBe(1);

      const reserveErr = await request(app.getHttpServer())
        .post('/api/v1/remote-workspace/desk')
        .send({})
        .expect(409);
      expect(reserveErr.body.success).toBe(false);
      expect(reserveErr.body.error.code).toBe('CHECK_IN_REQUIRED');

      const valErr = await request(app.getHttpServer())
        .patch('/api/v1/remote-workspace/status')
        .send({ status: 'brb' })
        .expect(400);
      expect(valErr.body.success).toBe(false);
      expect(valErr.body.error.code).toBe('VALIDATION_ERROR');
      expect(valErr.body.error.details[0]).toMatchObject({ field: 'brbMinutes' });
    } finally {
      await app.close();
    }
  });
});
