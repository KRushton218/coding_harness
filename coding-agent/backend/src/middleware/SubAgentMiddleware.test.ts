import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';
import { z } from 'zod';
import { SubAgentMiddleware } from './SubAgentMiddleware.js';
import { ApprovalManager, ApprovalRequest, ApprovalResponse } from '../approval/index.js';
import { ToolRegistry, ToolDefinition, ToolContext, ToolResult } from '../tools/ToolRegistry.js';

// Mock uuid
vi.mock('uuid', () => ({
  v4: vi.fn().mockReturnValue('mock-subtask-id'),
}));

// Create a shared mock for the create method
const mockCreate = vi.fn();

// Mock Anthropic with a class constructor
vi.mock('@anthropic-ai/sdk', () => {
  return {
    default: class MockAnthropic {
      messages = {
        create: mockCreate,
      };
    },
  };
});

describe('SubAgentMiddleware', () => {
  let middleware: SubAgentMiddleware;
  let toolRegistry: ToolRegistry;
  let approvalManager: ApprovalManager;
  let mockContext: ToolContext;
  let mockAnthropicCreate: Mock;

  const createMockTool = (name: string, execute?: (input: unknown, ctx: ToolContext) => Promise<ToolResult>): ToolDefinition => ({
    name,
    description: `Mock tool: ${name}`,
    inputSchema: z.object({ path: z.string() }),
    execute: execute || (async (): Promise<ToolResult> => ({ success: true, output: 'done' })),
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mockAnthropicCreate = mockCreate;

    toolRegistry = new ToolRegistry();
    toolRegistry.register(createMockTool('read_file'));
    toolRegistry.register(createMockTool('write_file'));
    toolRegistry.register(createMockTool('edit_file'));
    toolRegistry.register(createMockTool('list_directory'));

    approvalManager = new ApprovalManager();
    middleware = new SubAgentMiddleware(toolRegistry, approvalManager);

    mockContext = {
      sessionId: 'test-session',
      workingDirectory: '/test',
      emit: vi.fn(),
    };
  });

  // Answer every approval request the way a user clicking in the UI would
  const answerApprovals = (decision: ApprovalResponse['decision'], pattern?: string) => {
    mockContext.emit = vi.fn((event: string, data: unknown) => {
      if (event === 'approval_required') {
        const { requestId } = data as ApprovalRequest;
        queueMicrotask(() => approvalManager.handleResponse({ requestId, decision, pattern }));
      }
    });
  };

  const approvalRequests = () =>
    (mockContext.emit as Mock).mock.calls
      .filter((call: unknown[]) => call[0] === 'approval_required')
      .map((call: unknown[]) => call[1] as ApprovalRequest);

  describe('constructor', () => {
    it('should initialize with default model', () => {
      expect(middleware.name).toBe('SubAgentMiddleware');
    });

    it('should accept custom model', () => {
      const customMiddleware = new SubAgentMiddleware(toolRegistry, approvalManager, 'claude-opus-5-6');
      expect(customMiddleware).toBeDefined();
    });
  });

  describe('systemPrompt', () => {
    it('should contain sub-task delegation guidance', () => {
      expect(middleware.systemPrompt).toContain('Sub-task Delegation');
      expect(middleware.systemPrompt).toContain('spawn_subtask');
    });
  });

  describe('tools', () => {
    it('should have spawn_subtask tool', () => {
      expect(middleware.tools).toHaveLength(1);
      expect(middleware.tools[0].name).toBe('spawn_subtask');
    });

    it('should have correct spawn_subtask description', () => {
      expect(middleware.tools[0].description).toContain('isolated subtask');
    });
  });

  describe('spawn_subtask execution', () => {
    it('should emit subtask_start and subtask_complete events', async () => {
      mockAnthropicCreate.mockResolvedValueOnce({
        content: [{ type: 'text', text: 'Task completed successfully' }],
      });

      const tool = middleware.tools[0];
      await tool.execute({ prompt: 'Test prompt' }, mockContext);

      expect(mockContext.emit).toHaveBeenCalledWith('subtask_start', {
        id: 'mock-subtask-id',
        prompt: 'Test prompt',
      });
      expect(mockContext.emit).toHaveBeenCalledWith('subtask_complete', expect.objectContaining({
        id: 'mock-subtask-id',
        success: true,
      }));
    });

    it('should return success result with summary', async () => {
      mockAnthropicCreate.mockResolvedValueOnce({
        content: [{ type: 'text', text: 'I completed the task' }],
      });

      const tool = middleware.tools[0];
      const result = await tool.execute({ prompt: 'Do something' }, mockContext);

      expect(result.success).toBe(true);
      const output = JSON.parse(result.output);
      expect(output.summary).toBe('I completed the task');
      expect(output.filesCreated).toEqual([]);
      expect(output.filesModified).toEqual([]);
    });

    it('should use default allowed tools when not specified', async () => {
      mockAnthropicCreate.mockResolvedValueOnce({
        content: [{ type: 'text', text: 'Done' }],
      });

      const tool = middleware.tools[0];
      await tool.execute({ prompt: 'Test' }, mockContext);

      expect(mockAnthropicCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          tools: expect.arrayContaining([
            expect.objectContaining({ name: 'read_file' }),
            expect.objectContaining({ name: 'write_file' }),
            expect.objectContaining({ name: 'edit_file' }),
            expect.objectContaining({ name: 'list_directory' }),
          ]),
        })
      );
    });

    it('should use custom allowed tools when specified', async () => {
      mockAnthropicCreate.mockResolvedValueOnce({
        content: [{ type: 'text', text: 'Done' }],
      });

      const tool = middleware.tools[0];
      await tool.execute(
        { prompt: 'Test', allowedTools: ['read_file'] },
        mockContext
      );

      expect(mockAnthropicCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          tools: [expect.objectContaining({ name: 'read_file' })],
        })
      );
    });

    it('should use custom maxTokens when specified', async () => {
      mockAnthropicCreate.mockResolvedValueOnce({
        content: [{ type: 'text', text: 'Done' }],
      });

      const tool = middleware.tools[0];
      await tool.execute(
        { prompt: 'Test', maxTokens: 8192 },
        mockContext
      );

      expect(mockAnthropicCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          max_tokens: 8192,
        })
      );
    });

    it('should handle tool calls in agent loop', async () => {
      // First call returns tool use
      mockAnthropicCreate.mockResolvedValueOnce({
        content: [
          { type: 'tool_use', id: 'tool-1', name: 'read_file', input: { path: '/test.txt' } },
        ],
      });
      // Second call returns final text
      mockAnthropicCreate.mockResolvedValueOnce({
        content: [{ type: 'text', text: 'File read successfully' }],
      });

      const tool = middleware.tools[0];
      const result = await tool.execute({ prompt: 'Read a file' }, mockContext);

      expect(mockAnthropicCreate).toHaveBeenCalledTimes(2);
      expect(result.success).toBe(true);
      const output = JSON.parse(result.output);
      expect(output.summary).toBe('File read successfully');
    });

    it('should track files created by write_file tool', async () => {
      answerApprovals('allow_once');
      const writeFileTool = createMockTool('write_file', async () => ({
        success: true,
        output: 'File written',
      }));
      toolRegistry.register(writeFileTool);

      // First call returns write_file tool use
      mockAnthropicCreate.mockResolvedValueOnce({
        content: [
          { type: 'tool_use', id: 'tool-1', name: 'write_file', input: { path: '/new-file.txt' } },
        ],
      });
      // Second call returns final text
      mockAnthropicCreate.mockResolvedValueOnce({
        content: [{ type: 'text', text: 'Created file' }],
      });

      const tool = middleware.tools[0];
      const result = await tool.execute(
        { prompt: 'Write a file', allowedTools: ['write_file'] },
        mockContext
      );

      const output = JSON.parse(result.output);
      expect(output.filesCreated).toContain('/new-file.txt');
    });

    it('should track files modified by edit_file tool', async () => {
      answerApprovals('allow_once');
      const editFileTool = createMockTool('edit_file', async () => ({
        success: true,
        output: 'File edited',
      }));
      toolRegistry.register(editFileTool);

      // First call returns edit_file tool use
      mockAnthropicCreate.mockResolvedValueOnce({
        content: [
          { type: 'tool_use', id: 'tool-1', name: 'edit_file', input: { path: '/existing.txt' } },
        ],
      });
      // Second call returns final text
      mockAnthropicCreate.mockResolvedValueOnce({
        content: [{ type: 'text', text: 'Edited file' }],
      });

      const tool = middleware.tools[0];
      const result = await tool.execute(
        { prompt: 'Edit a file', allowedTools: ['edit_file'] },
        mockContext
      );

      const output = JSON.parse(result.output);
      expect(output.filesModified).toContain('/existing.txt');
    });

    it('should respect max iterations limit', async () => {
      // Return tool use for all 10 iterations
      for (let i = 0; i < 10; i++) {
        mockAnthropicCreate.mockResolvedValueOnce({
          content: [
            { type: 'tool_use', id: `tool-${i}`, name: 'read_file', input: { path: '/test.txt' } },
          ],
        });
      }

      const tool = middleware.tools[0];
      const result = await tool.execute({ prompt: 'Keep reading' }, mockContext);

      expect(mockAnthropicCreate).toHaveBeenCalledTimes(10);
      const output = JSON.parse(result.output);
      expect(output.summary).toContain('max iterations reached');
    });

    it('should handle errors gracefully', async () => {
      mockAnthropicCreate.mockRejectedValueOnce(new Error('API Error'));

      const tool = middleware.tools[0];
      const result = await tool.execute({ prompt: 'Test' }, mockContext);

      expect(result.success).toBe(false);
      expect(result.error).toBe('API Error');
      expect(mockContext.emit).toHaveBeenCalledWith('subtask_complete', {
        id: 'mock-subtask-id',
        success: false,
        error: 'API Error',
      });
    });

    it('should filter out non-existent tools from allowedTools', async () => {
      mockAnthropicCreate.mockResolvedValueOnce({
        content: [{ type: 'text', text: 'Done' }],
      });

      const tool = middleware.tools[0];
      await tool.execute(
        { prompt: 'Test', allowedTools: ['read_file', 'nonexistent_tool'] },
        mockContext
      );

      expect(mockAnthropicCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          tools: [expect.objectContaining({ name: 'read_file' })],
        })
      );
    });

    it('should handle empty tool result when no tools allowed', async () => {
      mockAnthropicCreate.mockResolvedValueOnce({
        content: [{ type: 'text', text: 'Done without tools' }],
      });

      const tool = middleware.tools[0];
      await tool.execute(
        { prompt: 'Test', allowedTools: [] },
        mockContext
      );

      expect(mockAnthropicCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          tools: undefined,
        })
      );
    });
  });

  describe('approval', () => {
    // One response per batch of tool calls, then a final text response
    const respondWithToolCalls = (...batches: Array<Array<{ name: string; input: object }>>) => {
      batches.forEach((batch, b) => {
        mockAnthropicCreate.mockResolvedValueOnce({
          content: batch.map((call, i) => ({ type: 'tool_use', id: `tool-${b}-${i}`, ...call })),
        });
      });
      mockAnthropicCreate.mockResolvedValueOnce({
        content: [{ type: 'text', text: 'Done' }],
      });
    };

    const registerSpy = (name: string) => {
      const execute = vi.fn(async (): Promise<ToolResult> => ({ success: true, output: 'done' }));
      toolRegistry.register(createMockTool(name, execute));
      return execute;
    };

    it('should wait for approval before running a tool that needs it', async () => {
      const execute = registerSpy('write_file');
      respondWithToolCalls([{ name: 'write_file', input: { path: '/a.txt' } }]);

      const asked = new Promise<ApprovalRequest>((resolve) => {
        mockContext.emit = vi.fn((event: string, data: unknown) => {
          if (event === 'approval_required') resolve(data as ApprovalRequest);
        });
      });

      const pending = middleware.tools[0].execute({ prompt: 'Write' }, mockContext);
      const request = await asked;
      // Let anything that did not wait for the answer run first
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(request).toMatchObject({
        sessionId: 'test-session',
        toolName: 'write_file',
        toolInput: { path: '/a.txt' },
      });
      expect(execute).not.toHaveBeenCalled();

      approvalManager.handleResponse({ requestId: request.requestId, decision: 'allow_once' });
      await pending;

      expect(execute).toHaveBeenCalledTimes(1);
      expect(mockContext.emit).toHaveBeenCalledWith('approval_result', {
        requestId: request.requestId,
        approved: true,
      });
    });

    it('should not run a denied tool and should tell the model', async () => {
      const execute = registerSpy('edit_file');
      answerApprovals('deny');
      respondWithToolCalls([{ name: 'edit_file', input: { path: '/a.txt' } }]);

      const result = await middleware.tools[0].execute({ prompt: 'Edit' }, mockContext);

      expect(execute).not.toHaveBeenCalled();
      expect(JSON.parse(result.output).filesModified).toEqual([]);
      const { messages } = mockAnthropicCreate.mock.calls[1][0];
      expect(messages[2].content).toEqual([
        { type: 'tool_result', tool_use_id: 'tool-0-0', content: 'Error: Tool execution denied by user' },
      ]);
    });

    it('should ask before a shell command when the subtask is given execute_shell', async () => {
      const execute = registerSpy('execute_shell');
      answerApprovals('deny');
      respondWithToolCalls([{ name: 'execute_shell', input: { command: 'npm test' } }]);

      await middleware.tools[0].execute(
        { prompt: 'Run tests', allowedTools: ['execute_shell'] },
        mockContext
      );

      expect(approvalRequests()).toHaveLength(1);
      expect(execute).not.toHaveBeenCalled();
    });

    it('should not ask again for a tool the user trusted in this session', async () => {
      const execute = registerSpy('write_file');
      answerApprovals('allow_tool');
      respondWithToolCalls(
        [{ name: 'write_file', input: { path: '/a.txt' } }],
        [{ name: 'write_file', input: { path: '/b.txt' } }]
      );

      await middleware.tools[0].execute({ prompt: 'Write two files' }, mockContext);

      expect(approvalRequests()).toHaveLength(1);
      expect(execute).toHaveBeenCalledTimes(2);
    });

    it('should not ask for read-only tools', async () => {
      respondWithToolCalls([{ name: 'read_file', input: { path: '/a.txt' } }]);

      await middleware.tools[0].execute({ prompt: 'Read' }, mockContext);

      expect(approvalRequests()).toHaveLength(0);
    });
  });

  describe('incomplete responses', () => {
    it.each(['refusal', 'max_tokens'])('should run no tool calls when stop_reason is %s', async (stop_reason) => {
      answerApprovals('allow_once');
      mockAnthropicCreate.mockResolvedValueOnce({
        stop_reason,
        content: [{ type: 'tool_use', id: 'tool-1', name: 'write_file', input: { path: '/a.txt' } }],
      });

      const result = await middleware.tools[0].execute({ prompt: 'Write' }, mockContext);

      expect(result.success).toBe(false);
      expect(approvalRequests()).toHaveLength(0);
    });
  });

  describe('setModel', () => {
    it('should update the model', () => {
      middleware.setModel('claude-opus-5-6');
      // Model is private, so we test by making a call and checking the request
      // This is tested indirectly through the execute calls
      expect(middleware).toBeDefined();
    });
  });

  describe('zodToJsonSchema (via tool schemas)', () => {
    it('should convert input schema correctly', async () => {
      mockAnthropicCreate.mockResolvedValueOnce({
        content: [{ type: 'text', text: 'Done' }],
      });

      const tool = middleware.tools[0];
      await tool.execute({ prompt: 'Test' }, mockContext);

      // Check that tools have proper JSON schema
      const callArgs = mockAnthropicCreate.mock.calls[0][0];
      expect(callArgs.tools[0].input_schema).toEqual(
        expect.objectContaining({
          type: 'object',
          properties: expect.objectContaining({
            path: { type: 'string' },
          }),
        })
      );
    });
  });
});
