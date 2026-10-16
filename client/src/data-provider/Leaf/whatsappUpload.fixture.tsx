import { createServer } from 'node:http';
import axios from 'axios';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import type { ServerResponse } from 'node:http';

export type HttpCall = { method: string; path: string; body: string };

/** Runs the external HTTP boundary locally; hooks, transport and query state remain real. */
export async function openWhatsAppHttp(
  handler: (call: HttpCall, response: ServerResponse) => void,
) {
  const calls: HttpCall[] = [];
  const server = createServer((incoming, response) => {
    response.setHeader('Access-Control-Allow-Origin', '*');
    response.setHeader('Connection', 'close');
    response.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    response.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
    if (incoming.method === 'OPTIONS') {
      response.end();
      return;
    }
    const chunks: Buffer[] = [];
    incoming.on('data', (chunk: Buffer) => chunks.push(chunk));
    incoming.on('end', () => {
      const call = {
        method: incoming.method!,
        path: incoming.url!,
        body: Buffer.concat(chunks).toString(),
      };
      calls.push(call);
      response.setHeader('Content-Type', 'application/json');
      handler(call, response);
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('TEST_HTTP_ADDRESS_MISSING');
  const previousUrl = axios.defaults.baseURL;
  axios.defaults.baseURL = `http://127.0.0.1:${address.port}`;
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    logger: { log: console.log, warn: console.warn, error: () => undefined },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return {
    calls,
    client,
    wrapper,
    close: async () => {
      client.clear();
      axios.defaults.baseURL = previousUrl;
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    },
  };
}
