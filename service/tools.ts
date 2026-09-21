export interface ToolProperty {
  type: string;
  description: string;
  enum?: string[];
  properties?: Record<string, ToolProperty>;
  items?: ToolProperty;
}

export interface ToolFunctionDeclaration {
  name: string;
  description: string;
  parameters: {
    type: 'object';
    properties: Record<string, ToolProperty>;
    required?: string[];
  };
}

export const TASKBOARD_TOOL_DECLARATION: ToolFunctionDeclaration = {
  name: 'taskboard',
  description: 'Inspect and manage tasks, issues, and raw ideas on the GitHub Task Board',
  parameters: {
    type: 'object',
    properties: {
      action: {
        type: 'string',
        description: 'The taskboard action to perform',
        enum: [
          'tasks.list',
          'tasks.get',
          'tasks.create',
          'tasks.update',
          'tasks.close',
          'scratchpad.read',
          'scratchpad.append',
          'scratchpad.replace',
        ],
      },
      parameters: {
        type: 'object',
        description: 'Inputs for the taskboard action',
        properties: {
          status: {
            type: 'string',
            description: 'Filter tasks by status: todo, in-progress, done, or all',
            enum: ['todo', 'in-progress', 'done', 'all'],
          },
          label: {
            type: 'string',
            description: 'Filter tasks by label name',
          },
          number: {
            type: 'number',
            description: 'GitHub issue number',
          },
          title: {
            type: 'string',
            description: 'Task or issue title',
          },
          body: {
            type: 'string',
            description: 'Task or issue body description',
          },
          state: {
            type: 'string',
            description: 'Issue state (open, closed)',
            enum: ['open', 'closed'],
          },
          idea: {
            type: 'string',
            description: 'Raw idea or thought to capture',
          },
          theme: {
            type: 'string',
            description: 'Theme or topic grouping for the idea',
          },
          content: {
            type: 'string',
            description: 'Full markdown content for replacing the scratchpad',
          },
        },
      },
    },
    required: ['action'],
  },
};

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
        skip_enrichment: {
          type: 'boolean',
          description: 'Optional flag to skip small model prompt enrichment and clarity validation',
        },
      },
      required: ['branch_name', 'prompt'],
    },
  },
  {
    name: 'create_session',
    description: 'Creates a new autonomous coding agent session. Can create in an isolated git worktree branch, or in the project root if branch_name is omitted.',
    parameters: {
      type: 'object',
      properties: {
        prompt: {
          type: 'string',
          description: 'The task instructions for the coding agent to execute',
        },
        branch_name: {
          type: 'string',
          description: 'Optional branch/worktree name for an isolated worktree. Omit to start in the project root.',
        },
        base_branch: {
          type: 'string',
          description: 'Optional base git branch to branch off, defaults to main/master',
        },
        project_id: {
          type: 'string',
          description: 'Optional project ID; defaults to the current active project',
        },
        skip_enrichment: {
          type: 'boolean',
          description: 'Optional flag to skip small model prompt enrichment and clarity validation',
        },
      },
      required: ['prompt'],
    },
  },
  {
    name: 'openchamber',
    description: 'Control OpenChamber projects and sessions on the user\'s behalf. Supported actions: projects.list, session.list, session.create, session.send, session.status, session.messages, session.question, session.answer, session.permission.approve, session.permission.deny, session.auto_accept.',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          description: 'The OpenChamber action to perform',
          enum: [
            'projects.list',
            'session.list',
            'session.create',
            'session.send',
            'session.status',
            'session.messages',
            'session.question',
            'session.answer',
            'session.permission.approve',
            'session.permission.deny',
            'session.auto_accept',
          ],
        },
        parameters: {
          type: 'object',
          description: 'Inputs for the action',
          properties: {
            projectId: { type: 'string', description: 'Configured project ID' },
            directory: { type: 'string', description: 'Target directory' },
            sessionId: { type: 'string', description: 'Target session ID' },
            prompt: { type: 'string', description: 'Task prompt or message' },
            worktree: { type: 'string', description: 'Branch name for new worktree. Omit for root project session.' },
            base_branch: { type: 'string', description: 'Base git branch for worktree' },
            limit: { type: 'number', description: 'Maximum items to return' },
            text: { type: 'string', description: 'Message text to send' },
            agent: { type: 'string', description: 'Agent name (defaults to build)' },
            model: { type: 'string', description: 'Model identifier' },
            requestId: { type: 'string', description: 'Pending question or permission request ID, when known' },
            answer: { type: 'string', description: 'The user\'s spoken answer for a pending question' },
            scope: {
              type: 'string',
              description: 'Permission approval scope: "once" (default) or "always" (enables auto-accept)',
              enum: ['once', 'always'],
            },
            enabled: {
              type: 'boolean',
              description: 'true to enable auto-accept permissions mode; false to disable',
            },
            delivery: {
              type: 'string',
              description: 'Delivery mode for session.send: "pending" (default: queues message until agent is idle) or "immediate" (interrupts active turn now).',
              enum: ['immediate', 'pending'],
            },
          },
        },
      },
      required: ['action'],
    },
  },
  {
    name: 'get_pending_question',
    description:
      'Reads the question an agent session is blocked on, including every choice, its description, and whether custom text input ("Type your own answer") is supported. Call this whenever a session is waiting-question before telling the user to open OpenChamber.',
    parameters: {
      type: 'object',
      properties: {
        session_id: {
          type: 'string',
          description: 'The session that is waiting for an answer',
        },
      },
      required: ['session_id'],
    },
  },
  {
    name: 'answer_session_question',
    description:
      'Submits the user\'s chosen answer or custom text to the pending question blocking an agent session, so the agent continues without anyone opening OpenChamber. For bundled questions (multiple questions asked together), all questions in the bundle must be answered; partial submissions are rejected. Pass answers: [choice1, choice2, ...] containing answers for every question in order. Each answer can be an option label or custom text input ("Type your own answer").',
    parameters: {
      type: 'object',
      properties: {
        session_id: {
          type: 'string',
          description: 'The session that is waiting for an answer',
        },
        answer: {
          type: 'string',
          description: 'The user\'s chosen option label, or their custom text answer when providing an alternative ("Type your own answer")',
        },
        answers: {
          type: 'array',
          description: 'Required when the request is a bundle of multiple questions: a list of chosen answers (option labels or custom text inputs) in order corresponding to each question in the bundle, or multiple selected choices for a multi-select question',
          items: {
            type: 'string',
            description: 'Answer choice label or custom text input for a question',
          },
        },
        request_id: {
          type: 'string',
          description: 'Optional pending question request ID from get_pending_question; looked up automatically when omitted',
        },
      },
      required: ['session_id'],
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
        delivery: {
          type: 'string',
          description: 'Delivery mode: "pending" (default: queues the message until agent finishes its current work and becomes idle) or "immediate" (interrupts active turn now).',
          enum: ['immediate', 'pending'],
        },
      },
      required: ['session_id', 'text'],
    },
  },
  {
    name: 'approve_permission',
    description: 'Approve a pending permission request for an agent session directly over voice so work continues without manual desktop interaction',
    parameters: {
      type: 'object',
      properties: {
        session_id: {
          type: 'string',
          description: 'Session ID that is waiting for permission approval',
        },
        request_id: {
          type: 'string',
          description: 'Optional permission request ID; automatically detected if omitted',
        },
        scope: {
          type: 'string',
          description: 'Approval scope: "once" (approve this request, default) or "always" (approve this and enable auto-accept for the session)',
          enum: ['once', 'always'],
        },
      },
      required: ['session_id'],
    },
  },
  {
    name: 'deny_permission',
    description: 'Deny or reject a pending permission request for an agent session',
    parameters: {
      type: 'object',
      properties: {
        session_id: {
          type: 'string',
          description: 'Session ID that is waiting for permission approval',
        },
        request_id: {
          type: 'string',
          description: 'Optional permission request ID; automatically detected if omitted',
        },
        reason: {
          type: 'string',
          description: 'Optional reason for denying the permission',
        },
      },
      required: ['session_id'],
    },
  },
  {
    name: 'set_session_auto_accept',
    description: 'Configure auto-accept permissions mode for an agent session so future permissions are automatically approved without blocking',
    parameters: {
      type: 'object',
      properties: {
        session_id: {
          type: 'string',
          description: 'Session ID to configure',
        },
        enabled: {
          type: 'boolean',
          description: 'true to enable auto-accepting permissions for this session, false to disable',
        },
      },
      required: ['session_id', 'enabled'],
    },
  },
  {
    name: 'get_session_auto_accept',
    description: 'Check whether auto-accept permissions mode is currently enabled for an agent session',
    parameters: {
      type: 'object',
      properties: {
        session_id: {
          type: 'string',
          description: 'Session ID to inspect',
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
  {
    // The live roster is capped so it stays cheap on every turn. Search is what
    // makes that cap safe: everything outside the window is still reachable,
    // so the limit costs recall rather than capability.
    name: 'search_sessions',
    description:
      'Searches every session in the project, including ones outside the live roster. Use when the user mentions a session that is not in your current view, or asks for all sessions in a particular state.',
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Text to match against session titles, e.g. "auth" or "mobile"',
        },
        state: {
          type: 'string',
          description: 'Filter by state: working, blocked (needs the user), idle, or all',
          enum: ['all', 'working', 'blocked', 'idle'],
        },
        worktree: {
          type: 'string',
          description: 'Only sessions in this worktree name',
        },
        limit: {
          type: 'number',
          description: 'Maximum results to return, default 25',
        },
      },
    },
  },
  {
    name: 'read_session_messages',
    description:
      'Reads the recent conversation in a session so you can summarise what an agent has been doing or what it last said. Prefer a small limit: the result is spoken aloud.',
    parameters: {
      type: 'object',
      properties: {
        session_id: {
          type: 'string',
          description: 'The session to read',
        },
        limit: {
          type: 'number',
          description: 'How many recent messages to read, 1 to 20. Defaults to 6.',
        },
      },
      required: ['session_id'],
    },
  },
  {
    name: 'enter_standby',
    description:
      'Put the voice call into standby: the microphone stops listening, so room speech and side conversations trigger nothing, while the call stays connected. Use this when the developer is finished for now and wants to wait for running sessions. A session finishing, asking a question, needing permission, or erroring wakes the call automatically. Prefer this over hanging up while work is still running.',
    parameters: {
      type: 'object',
      properties: {
        reason: { type: 'string', description: 'Short note on why the call is going idle' },
        wait_seconds: { type: 'number', description: 'Optional duration in seconds to wait in standby before automatically waking up and resuming listening' },
      },
    },
  },
  {
    name: 'resume_standby',
    description:
      'Leave standby and start listening to the developer again. Only needed to come back before a session event wakes the call.',
    parameters: {
      type: 'object',
      properties: {},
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
