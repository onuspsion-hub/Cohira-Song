import { describe, it, expect } from 'vitest';
import { streamTokens, collectStream } from '../streaming/index.js';
import type { StreamEvent } from '../types.js';

describe('streamTokens', () => {
  it('keeps usage-only terminal frames with an empty choices array', async () => {
    const frames = [
      { choices: [{ delta: { content: 'A' }, finish_reason: 'stop' }] },
      { choices: [], usage: { prompt_tokens: 9000, completion_tokens: 17, total_tokens: 9017 } },
    ];
    const result = await collectStream(streamTokens(new Response(frames.map(f => `data: ${JSON.stringify(f)}\n\n`).join('') + 'data: [DONE]\n\n')));
    expect(result.usage).toEqual({ promptTokens: 9000, completionTokens: 17, totalTokens: 9017 });
  });
  it('merges Anthropic cumulative usage snapshots without double counting', async () => {
    const frames = [
      { type: 'message_start', message: { usage: { input_tokens: 9000, output_tokens: 1 } } },
      { type: 'content_block_delta', delta: { text: 'A' } },
      { type: 'message_delta', usage: { output_tokens: 17 } },
    ];
    const result = await collectStream(streamTokens(new Response(frames.map(f => `data: ${JSON.stringify(f)}\n\n`).join(''))));
    expect(result.content).toBe('A');
    expect(result.usage).toEqual({ promptTokens: 9000, completionTokens: 17, totalTokens: 9017 });
  });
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
