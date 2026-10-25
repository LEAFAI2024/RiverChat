import express from 'express';
import request from 'supertest';
import type { ErrorRequestHandler } from 'express';
import { leafRouteRequirements } from '../features/permissions';
import { harness, owner } from './task-mutations.helper';
import { createTaskMutationRouter } from './task-http';
import { FoundationError } from '../foundation/types';

function app() {
  const h = harness();
  const server = express();
  server.use(express.json());
  server.use(
    '/api/auth/leaf/work/tasks',
    createTaskMutationRouter({
      service: h.service,
      requireAuth: (req, res, next) => {
        if (req.get('x-test-session') !== 'fixture') {
          res.sendStatus(401);
          return;
        }
        next();
      },
      context: async () => owner,
      handle: (run) => (req, res, next) => {
        void run(req, res).catch(next);
      },
    }),
  );
  const errors: ErrorRequestHandler = (error, _req, res, _next) => {
    res
      .status(400)
      .json({ error_code: error instanceof FoundationError ? error.code : 'TEST_FAILED' });
  };
  server.use(errors);
  return { server, ...h };
}

test('both PATCH routes use the authenticated owner and actual remote mutation/preflight', async () => {
  const h = app();
  const task = await request(h.server)
    .patch('/api/auth/leaf/work/tasks/764/17')
    .set('x-test-session', 'fixture')
    .send({ status: 'inprogress' });
  expect(task.status).toBe(200);
  expect(task.body).toMatchObject({
    submitted: true,
    sourceTool: 'update_ai_task',
    snapshotRefreshed: true,
  });
  const subtask = await request(h.server)
    .patch('/api/auth/leaf/work/tasks/764/17/subtasks/21')
    .set('x-test-session', 'fixture')
    .send({ status: 'completed' });
  expect(subtask.status).toBe(200);
  expect(subtask.body).toMatchObject({ submitted: true, sourceTool: 'update_ai_subtask' });
  expect(h.context).toHaveBeenCalledWith(owner.riverUserId, owner.sessionId);
  expect(leafRouteRequirements('PATCH', '/work/tasks/764/17')).toEqual([
    { feature: 'LEAF_TASKS', actions: ['UPDATE'] },
  ]);
});

test('does not contact PMS for an unauthenticated request or attacker-supplied owner fields', async () => {
  const h = app();
  expect(
    (
      await request(h.server)
        .patch('/api/auth/leaf/work/tasks/764/17')
        .send({ status: 'completed' })
    ).status,
  ).toBe(401);
  const bad = await request(h.server)
    .patch('/api/auth/leaf/work/tasks/764/17')
    .set('x-test-session', 'fixture')
    .send({ status: 'completed', updated_by_user_id: 999 });
  expect(bad.status).toBe(400);
  expect(bad.body.error_code).toBe('INVALID_TASK_UPDATE');
  expect(h.sent).toEqual([]);
});
