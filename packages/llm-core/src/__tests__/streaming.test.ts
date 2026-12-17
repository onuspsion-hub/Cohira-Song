import { describe, it, expect } from 'vitest';
import { streamTokens } from '../streaming/index.js';
import type { StreamEvent } from '../types.js';

describe('streamTokens', () => {
  it('finishes on the OpenAI [DONE] marker even if the response stays open', async () => {
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(
          'data: {"choices":[{"delta":{"content":"2"},"finish_reason":null}]}\n\n'
        ));
        controller.enqueue(encoder.encode('data: [DONE]\n\n'));
      },
    });
    const response = new Response(body, {
      headers: { 'Content-Type': 'text/event-stream' },
    });

    const events = await Promise.race<StreamEvent[]>([
      (async () => {
        const output: StreamEvent[] = [];
        for await (const event of streamTokens(response)) {
          output.push(event);
        }
        return output;
      })(),
      new Promise<StreamEvent[]>((_, reject) => {
        setTimeout(() => reject(new Error('stream did not finish')), 250);
      }),
    ]);

    expect(events).toEqual([
      { type: 'token', token: '2' },
      { type: 'complete', content: '' },
    ]);
  });

  it('surfaces streamed provider error payloads', async () => {
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(
          `data: {"error":{"message":"generate_step() got an unexpected keyword argument 'temp'","type":"TypeError"}}\n\n`
        ));
        controller.enqueue(encoder.encode('data: [DONE]\n\n'));
      },
    });
    const response = new Response(body, {
      headers: { 'Content-Type': 'text/event-stream' },
    });

    const events: StreamEvent[] = [];
    for await (const event of streamTokens(response)) {
      events.push(event);
    }

    expect(events[0].type).toBe('error');
    if (events[0].type !== 'error') throw new Error('Expected error event');
    expect(events[0].error.message).toContain('unexpected keyword argument');
  });
});
