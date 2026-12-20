import { describe, expect, it } from 'vitest';
import { apiError, apiNotFound, apiSuccess, apiTooManyRequests, apiUnauthorized } from '@/server/api/respond';

describe('apiError', () => {
  it('responde no formato { error: { code, message } } com o status informado', async () => {
    const response = apiError(400, 'invalid_input', 'Valor inválido.');
    expect(response.status).toBe(400);
    const body = await response.json();
    expect(body).toEqual({ error: { code: 'invalid_input', message: 'Valor inválido.' } });
  });
});

describe('apiSuccess', () => {
  it('responde com os dados fornecidos e status 200 por padrão', async () => {
    const response = apiSuccess({ id: '1', saldoCentavos: 100 });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toEqual({ id: '1', saldoCentavos: 100 });
  });

  it('aceita um status customizado', async () => {
    const response = apiSuccess({ id: '1' }, 201);
    expect(response.status).toBe(201);
  });
});

describe('apiUnauthorized', () => {
  it('responde 401 genérico, sem distinguir o motivo', async () => {
    const response = apiUnauthorized();
    expect(response.status).toBe(401);
    const body = await response.json();
    expect(body.error.code).toBe('unauthorized');
  });
});

describe('apiTooManyRequests', () => {
  it('responde 429 e, se informado, define o header Retry-After', async () => {
    const response = apiTooManyRequests(30);
    expect(response.status).toBe(429);
    expect(response.headers.get('Retry-After')).toBe('30');
  });

  it('não define Retry-After quando não informado', async () => {
    const response = apiTooManyRequests();
    expect(response.headers.get('Retry-After')).toBeNull();
  });
});

describe('apiNotFound', () => {
  it('responde 404 com mensagem padrão', async () => {
    const response = apiNotFound();
    const body = await response.json();
    expect(response.status).toBe(404);
    expect(body.error.code).toBe('not_found');
  });
});
