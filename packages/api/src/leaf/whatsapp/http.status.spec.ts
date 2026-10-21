import express from 'express';
import request from 'supertest';
import type { Pool } from 'pg';
import { FoundationError } from '../foundation/types';
import { createWhatsAppRouter } from './http';

describe('WhatsApp HTTP source ownership errors', () => {
  test.each([
    ['WHATSAPP_SOURCE_UNCLAIMED', 409],
    ['WHATSAPP_BINDING_CONFLICT', 409],
  ])('returns a safe conflict response for %s', async (code, status) => {
    const reported: string[] = [];
    const app = express();
    app.use(
      '/whatsapp',
      createWhatsAppRouter({
        pool: {} as Pool,
        bindings: '[]',
        publicOrigin: 'http://localhost:33090',
        requireAuth(_req, _res, next) {
          next();
        },
        async context() {
          throw new FoundationError(code);
        },
        async authorizeWrite() {},
        reportFailure(value) {
          reported.push(value);
        },
      }),
    );

    const response = await request(app).get('/whatsapp/accounts').expect(status);
    expect(response.body).toEqual({ success: false, error_code: code, write_allowed: false });
    expect(response.headers['cache-control']).toBe('no-store');
    expect(reported).toEqual([code]);
  });

  test('does not expose unexpected error details', async () => {
    const app = express();
    app.use(
      '/whatsapp',
      createWhatsAppRouter({
        pool: {} as Pool,
        bindings: '[]',
        publicOrigin: 'http://localhost:33090',
        requireAuth(_req, _res, next) {
          next();
        },
        async context() {
          throw new Error('private source path');
        },
        async authorizeWrite() {},
        reportFailure() {},
      }),
    );

    const response = await request(app).get('/whatsapp/accounts').expect(500);
    expect(response.body).toEqual({
      success: false,
      error_code: 'WHATSAPP_REQUEST_FAILED',
      write_allowed: false,
    });
    expect(JSON.stringify(response.body)).not.toContain('private source path');
  });
});
