/**
 * The voice supervisor's tool surface: nine declarations, from R4 §3.3
 * (`.agents/run/oc-v2-revamp/explore/tool-surface-v2.md`).
 *
 * Each entry is a schema and nothing else — where a call executes, and how a
 * spoken reference becomes a session, belongs to the executor. Two rules hold
 * across every declaration here:
 *
 *   - No parameter is a session id, request id, form id, project id or
 *     directory. The model names work the way a person does — a title, a
 *     worktree, a description — and the service resolves it.
 *   - Every description says what comes back and how big it is, because the
 *     model reads the answer aloud and has to know when to stop.
 *
 * Type note: `ToolFunctionDeclaration` and `ToolProperty` are structurally
 * identical to `CallToolDeclaration` and `CallToolProperty` in
 * `service/providers/types.ts`, so a call adapter can take these directly with
 * no mapping step. They are declared locally rather than imported because that
 * file is frozen by design.md and owned by another wave; keep the two shapes in
 * step if either moves.
 */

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

export const TOOL_DECLARATIONS: ToolFunctionDeclaration[] = [
  {
    name: 'start_work',
    description:
      'Starts a coding agent on a task, in its own worktree or in the project root. Returns one spoken line naming where it started, or one line saying why it could not.',
    parameters: {
      type: 'object',
      properties: {
        task: {
          type: 'string',
          description:
            "What the agent should do, in the developer's own words, with the files and acceptance criteria they gave",
        },
        worktree: {
          type: 'string',
          description:
            'Short branch name for an isolated worktree, like fix-auth-flow. Leave it out to work in the project root.',
        },
      },
      required: ['task'],
    },
  },
  {
    name: 'tell',
    description:
      'Sends a message to a session that is already running. Returns one short confirmation line, or one line naming the closest sessions when the reference is ambiguous.',
    parameters: {
      type: 'object',
      properties: {
        session: {
          type: 'string',
          description:
            'Which session: its title or the worktree it runs in, as the developer says it. An internal id only if they say one first',
        },
        message: {
          type: 'string',
          description: 'What to say, close to the words the developer used',
        },
      },
      required: ['session', 'message'],
    },
  },
  {
    name: 'answer',
    description:
      'Answers the question a session is blocked on, so it can continue, or dismisses it with a note. Send either answers or a note, never both. Returns one line saying how many questions were answered, or one line saying what is still needed.',
    parameters: {
      type: 'object',
      properties: {
        session: {
          type: 'string',
          description: 'Which session is waiting',
        },
        answers: {
          type: 'array',
          description:
            "One answer per question, in the order they were read out; an option label or the developer's own words. Leave it out when dismissing the question with a note instead",
          items: { type: 'string', description: 'One answer' },
        },
        note: {
          type: 'string',
          description:
            'Only when dismissing the question instead of answering it: what to tell the agent. Send it instead of answers, never with them',
        },
      },
      required: ['session'],
    },
  },
  {
    name: 'permission',
    description:
      'Allows or denies what a session is asking to run. Returns one line saying what was decided, or one line saying there is nothing waiting.',
    parameters: {
      type: 'object',
      properties: {
        session: { type: 'string', description: 'Which session is asking' },
        decision: {
          type: 'string',
          description: 'Allow this once, or deny it',
          enum: ['allow', 'deny'],
        },
        reason: { type: 'string', description: 'Why it was denied, in the developer\'s words' },
      },
      required: ['session', 'decision'],
    },
  },
  {
    name: 'turn',
    description:
      'Stops the turn a session is running, or sends its last message again after a failure. Returns one short line saying which happened.',
    parameters: {
      type: 'object',
      properties: {
        session: { type: 'string', description: 'Which session' },
        action: {
          type: 'string',
          description:
            'Stop the turn in flight, or retry the last one. Retry is only valid when the last turn failed',
          enum: ['stop', 'retry'],
        },
      },
      required: ['session', 'action'],
    },
  },
  {
    name: 'read_reply',
    description:
      'Reads the last answer a session gave. With no session, reads the one this window has open: its name, what it is doing now, and its last answer. Ask for activity instead when the developer asks whether sessions are active: with no name, in Project or Workspace, it reports how many known sessions are working or blocked and names them from the events the service was last told, never their replies; in Session it reports that one session only. The status is activity, not whether a task succeeded, and no events is unknown, not none. Returns at most four hundred characters of an answer, or one short activity line.',
    parameters: {
      type: 'object',
      properties: {
        session: { type: 'string', description: 'Which session; leave it out for the open one' },
        purpose: {
          type: 'string',
          description:
            'Read the last answer (default), or activity only. Activity never returns a reply body.',
          enum: ['reply', 'activity'],
        },
      },
      required: [],
    },
  },
  {
    name: 'show',
    description:
      'Shows a session on screen, when a window is open, and only when the developer asked to see it. It is not a way to find out what is active. Returns one short line, or one line saying no window is open.',
    parameters: {
      type: 'object',
      properties: {
        session: { type: 'string', description: 'Which session' },
      },
      required: ['session'],
    },
  },
  {
    name: 'cost',
    description:
      'Says what this call and the coding sessions have cost so far. Returns one spoken line.',
    parameters: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'standby',
    description:
      'Stops listening without hanging up, and wakes on any session event. Returns one short line saying whether it is quiet or listening.',
    parameters: {
      type: 'object',
      properties: {
        on: {
          type: 'boolean',
          description: 'true to go quiet, false to listen again',
        },
        minutes: {
          type: 'number',
          description:
            'How long to stay quiet before listening again; leave it out to wait for an event',
        },
      },
      required: ['on'],
    },
  },
];

/**
 * The names above, in declaration order. Executors branch on these, and a
 * missing name is easier to see here than in a schema.
 */
export const TOOL_NAMES = [
  'start_work',
  'tell',
  'answer',
  'permission',
  'turn',
  'read_reply',
  'show',
  'cost',
  'standby',
] as const;

export type ToolName = (typeof TOOL_NAMES)[number];
