export interface ToolFunctionDeclaration {
  name: string;
  description: string;
  parameters: {
    type: 'object';
    properties: Record<string, {
      type: string;
      description: string;
      enum?: string[];
    }>;
    required?: string[];
  };
}

export const TOOL_DECLARATIONS: ToolFunctionDeclaration[] = [
  {
    name: 'start_task_worktree',
    description: 'Provisions an isolated git worktree and starts an autonomous coding agent session for a task',
    parameters: {
      type: 'object',
      properties: {
        branch_name: {
          type: 'string',
          description: 'The branch and worktree name to create, e.g. fix-auth-flow or feat-dark-mode',
        },
        prompt: {
          type: 'string',
          description: 'The full prompt and instructions for the coding agent to execute',
        },
        base_branch: {
          type: 'string',
          description: 'Optional base git branch to branch off, defaults to main/master',
        },
      },
      required: ['branch_name', 'prompt'],
    },
  },
  {
    name: 'list_active_sessions',
    description: 'Returns all current OpenChamber agent sessions, git worktree branches, and live statuses (idle, running, waiting-permission, waiting-question)',
    parameters: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'teleport_to_session',
    description: 'Jumps directly to a specific agent session in the OpenChamber user interface',
    parameters: {
      type: 'object',
      properties: {
        session_id: {
          type: 'string',
          description: 'The unique ID of the target session to switch to',
        },
      },
      required: ['session_id'],
    },
  },
  {
    name: 'send_session_message',
    description: 'Follows up or sends additional instructions or answers to an agent in an existing session',
    parameters: {
      type: 'object',
      properties: {
        session_id: {
          type: 'string',
          description: 'Target session ID',
        },
        text: {
          type: 'string',
          description: 'Instruction, answer, or message for the agent',
        },
      },
      required: ['session_id', 'text'],
    },
  },
  {
    name: 'approve_permission',
    description: 'Approve a pending permission or question request for an agent session',
    parameters: {
      type: 'object',
      properties: {
        session_id: {
          type: 'string',
          description: 'Session ID that is waiting for permission or question input',
        },
      },
      required: ['session_id'],
    },
  },
  {
    name: 'get_session_details',
    description: 'Retrieves full details for an agent session including total running duration, idle time, total message count, and the text content of the last message',
    parameters: {
      type: 'object',
      properties: {
        session_id: {
          type: 'string',
          description: 'The unique ID of the target session to inspect',
        },
      },
      required: ['session_id'],
    },
  },
];

export interface PendingToolExecution {
  callId: string;
  name: string;
  args: Record<string, any>;
  resolve: (result: Record<string, any>) => void;
  reject: (error: Error) => void;
  createdAt: number;
}
