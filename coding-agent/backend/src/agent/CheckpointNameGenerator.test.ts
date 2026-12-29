import { describe, it, expect, vi, beforeEach } from 'vitest';
import { CheckpointNameGenerator } from './CheckpointNameGenerator.js';

const mockCreate = vi.fn();

vi.mock('@anthropic-ai/sdk', () => ({
  default: class MockAnthropic {
    messages = { create: mockCreate };
  },
}));

describe('CheckpointNameGenerator', () => {
  // No usable assistant text and 5+ tool calls, so the name comes from the model
  const input = {
    userMessage: 'Rename the config module everywhere please',
    assistantText: '',
    toolCalls: Array.from({ length: 5 }, () => ({ name: 'edit_file', input: { path: '/a.ts' } })),
  };

  let generator: CheckpointNameGenerator;

  beforeEach(() => {
    vi.clearAllMocks();
    generator = new CheckpointNameGenerator();
    generator.setApiKey('test-key');
  });

  it('should read the name from the text block when thinking comes first', async () => {
    mockCreate.mockResolvedValueOnce({
      content: [
        { type: 'thinking', thinking: '', signature: 'sig' },
        { type: 'text', text: 'Rename config module' },
      ],
    });

    expect((await generator.generateName(input)).name).toBe('Rename config module');
  });

  it('should fall back to the user message when there is no text', async () => {
    mockCreate.mockResolvedValueOnce({ content: [] });

    expect((await generator.generateName(input)).name).toBe('Rename the config module...');
  });
});
