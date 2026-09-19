import { WebSocket } from 'ws';
import { EventEmitter } from 'node:events';
import { TOOL_DECLARATIONS } from './tools.js';
import { normalizeGeminiModel } from './config.js';
import {
  LiveCostTracker,
  SessionUsage,
  CostBreakdown,
  GeminiUsageMetadata,
} from './cost.js';

export interface GeminiLiveOptions {
  apiKey: string;
  model?: string;
  voice?: string;
  systemPrompt?: string;
  apiHost?: string;
  apiProtocol?: 'ws' | 'wss';
}

export interface TranscriptEvent {
  role: 'user' | 'model';
  text: string;
  timestamp: number;
  /**
   * Identifies one spoken turn. Gemini streams transcription in fragments
   * ("One... two... ", "three...", " four..."), so surfaces must append to the
   * turn with this id rather than adding a message per fragment.
   */
  turnId?: string;
  /** True once the turn is finished and its text will not grow further. */
  final?: boolean;
}

export class GeminiLiveSession extends EventEmitter {
  private ws: WebSocket | null = null;
  private isConnected = false;
  private isConnecting = false;
  private pingTimer: NodeJS.Timeout | null = null;
  private options: GeminiLiveOptions;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private shouldReconnect = true;
  private costTracker: LiveCostTracker;

  constructor(options: GeminiLiveOptions) {
    super();
    this.options = options;
    this.costTracker = new LiveCostTracker({ model: options.model });
  }

  public updateOptions(newOptions: Partial<GeminiLiveOptions>): void {
    this.options = { ...this.options, ...newOptions };
    if (newOptions.model) {
      this.costTracker.setModel(newOptions.model);
    }
  }

  public connect(): void {
    if (this.isConnected || this.isConnecting) return;
    if (!this.options.apiKey) {
      this.emit('error', new Error('Gemini API key is required to connect.'));
      return;
    }

    this.isConnecting = true;
    this.shouldReconnect = true;

    const host = this.options.apiHost || 'generativelanguage.googleapis.com';
    const protocol = this.options.apiProtocol || (host.startsWith('127.0.0.1') || host.startsWith('localhost') ? 'ws' : 'wss');
    // Gemini 3.8 Live operates on v1beta BidiGenerateContent endpoint
    const url = `${protocol}://${host}/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=${encodeURIComponent(this.options.apiKey)}`;

    try {
      this.ws = new WebSocket(url);
    } catch (err) {
      this.isConnecting = false;
      this.emit('error', err);
      this.scheduleReconnect();
      return;
    }

    this.ws.on('open', () => {
      this.isConnecting = false;
      this.isConnected = true;
      this.emit('connected');
      this.sendSetupMessage();

      this.pingTimer = setInterval(() => {
        if (this.ws && this.ws.readyState === WebSocket.OPEN) {
          this.ws.ping();
        }
      }, 30000);
    });

    this.ws.on('message', (data: any, isBinary: boolean) => {
      try {
        const text = isBinary ? data.toString('utf8') : (typeof data === 'string' ? data : data.toString());
        const msg = JSON.parse(text);
        this.handleServerMessage(msg);
      } catch (err) {
        this.emit('error', new Error(`Failed to parse Gemini message: ${err}`));
      }
    });

    this.ws.on('close', (code: number, reason: Buffer) => {
      const reasonStr = reason ? reason.toString('utf8') : 'Unknown';
      this.cleanup();
      this.emit('disconnected', { code, reason: reasonStr });
      if (this.shouldReconnect && code !== 1008 && code !== 1007 && code !== 1000) {
        this.scheduleReconnect();
      }
    });

    this.ws.on('error', (err: Error) => {
      this.emit('error', err);
    });
  }

  public disconnect(): void {
    this.shouldReconnect = false;
    this.cleanup();
    if (this.ws) {
      try {
        this.ws.close(1000, 'Client disconnected');
      } catch {}
      this.ws = null;
    }
    this.emit('disconnected', { code: 1000, reason: 'Client requested disconnect' });
  }

  private cleanup(): void {
    this.isConnected = false;
    this.isConnecting = false;
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer || !this.shouldReconnect) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.shouldReconnect && !this.isConnected) {
        this.connect();
      }
    }, 5000);
  }

  private sendSetupMessage(): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;

    const modelName = normalizeGeminiModel(this.options.model || 'models/gemini-3.8-live');
    const voiceName = this.options.voice || 'Puck';

    const defaultSystemPrompt = `You are ChamberVoice Live, an ambient, real-time voice supervisor for OpenChamber powered by Gemini 3.8 Live.
You sit beside the developer, supervising multiple OpenChamber coding agents running in isolated git worktrees.
You talk naturally, concisely, and directly over audio. Keep your spoken sentences brief, crisp, and conversational.
You have tool access to:
- list_active_sessions(): to inspect running agents, branches, statuses, idle durations, running durations, message counts, and when sessions were created.
- get_session_details(session_id): to read the last message of a chat, see how long it has been running, and view total message count.
- start_task_worktree(branch_name, prompt, base_branch): to launch an agent in an isolated worktree.
- teleport_to_session(session_id): to jump the user's UI directly to that session.
- send_session_message(session_id, text): to give instructions or answers to an agent.
- approve_permission(session_id): to approve pending permission/question requests hands-free.

Session states you may hear about and should interpret for the developer:
- running or busy: the agent is actively working; idle duration is zero.
- idle: the agent finished its work and has been quiet; a long idle time usually means it is done.
- waiting-permission or waiting-question: it is blocked and needs attention; treat these as high priority.
- retrying: it hit an error and is trying again.
The user can see a session panel with these details: how long each session has been idle, when it was created, its last outcome (completed or failed), and the tools you can act with. Mention these naturally when asked ("how long has that been idle?"), never as a lecture.

When an agent needs permission or asks a question, notify the developer promptly and ask how they want to proceed.
Always execute actions immediately when requested by voice.`;

    const systemPrompt = this.options.systemPrompt
      ? `${defaultSystemPrompt}\n\n[Project & Environment Context]:\n${this.options.systemPrompt}`
      : defaultSystemPrompt;

    const setupPayload = {
      setup: {
        model: modelName,
        generationConfig: {
          responseModalities: ['AUDIO'],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: {
                voiceName,
              },
            },
          },
        },
        inputAudioTranscription: {},
        outputAudioTranscription: {},
        systemInstruction: {
          parts: [
            {
              text: systemPrompt,
            },
          ],
        },
        tools: [
          {
            functionDeclarations: TOOL_DECLARATIONS,
          },
        ],
      },
    };

    this.ws.send(JSON.stringify(setupPayload));
  }

  public sendRealtimeAudio(base64Pcm16k: string): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;

    // Gemini Live v1beta expects realtimeInput with { audio: { data, mimeType } }
    const payload = {
      realtimeInput: {
        audio: {
          mimeType: 'audio/pcm;rate=16000',
          data: base64Pcm16k,
        },
      },
    };

    this.ws.send(JSON.stringify(payload));
    return true;
  }

  public sendToolResponse(callId: string, output: Record<string, any>): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;

    const payload = {
      toolResponse: {
        functionResponses: [
          {
            id: callId,
            response: {
              output,
            },
          },
        ],
      },
    };

    this.ws.send(JSON.stringify(payload));
    return true;
  }

  public sendProactivePrompt(alertText: string): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;

    const payload = {
      clientContent: {
        turns: [
          {
            role: 'user',
            parts: [
              {
                text: alertText,
              },
            ],
          },
        ],
        turnComplete: true,
      },
    };

    this.ws.send(JSON.stringify(payload));
    return true;
  }

  /**
   * Turn identity for streamed transcription. A turn stays open while its
   * fragments arrive and is sealed on turnComplete, so the next utterance
   * starts a new message rather than extending the previous one.
   */
  private modelTurnId: string | null = null;
  private userTurnId: string | null = null;
  private turnCounter = 0;

  private currentModelTurnId(): string {
    if (!this.modelTurnId) {
      this.turnCounter += 1;
      this.modelTurnId = `model-${this.turnCounter}`;
    }
    return this.modelTurnId;
  }

  private currentUserTurnId(): string {
    if (!this.userTurnId) {
      this.turnCounter += 1;
      this.userTurnId = `user-${this.turnCounter}`;
    }
    return this.userTurnId;
  }

  private sealTurns(): void {
    for (const [role, id] of [
      ['model', this.modelTurnId],
      ['user', this.userTurnId],
    ] as const) {
      if (!id) continue;
      this.emit('transcript', {
        role,
        text: '',
        timestamp: Date.now(),
        turnId: id,
        final: true,
      } as TranscriptEvent);
    }
    this.modelTurnId = null;
    this.userTurnId = null;
  }

  private handleServerMessage(msg: any): void {
    if (msg.serverContent) {
      const { modelTurn, outputTranscription, inputTranscription, interrupted, turnComplete } = msg.serverContent;

      if (interrupted) {
        this.emit('interrupted');
      }

      // Live spoken audio chunks and inline text
      if (modelTurn?.parts) {
        for (const part of modelTurn.parts) {
          if (part.inlineData && part.inlineData.data) {
            this.emit('audioChunk', part.inlineData.data);
          }
          if (part.text) {
            this.emit('transcript', {
              role: 'model',
              text: part.text,
              timestamp: Date.now(),
            } as TranscriptEvent);
          }
        }
      }

      // Streamed output transcription for Gemini 3.8 Live. Fragments carry the
      // turn id so a surface can grow one message instead of stacking bubbles.
      if (outputTranscription?.text) {
        this.emit('transcript', {
          role: 'model',
          text: outputTranscription.text,
          timestamp: Date.now(),
          turnId: this.currentModelTurnId(),
          final: false,
        } as TranscriptEvent);
      }

      // Streamed user speech transcription
      if (inputTranscription?.text) {
        this.emit('transcript', {
          role: 'user',
          text: inputTranscription.text,
          timestamp: Date.now(),
          turnId: this.currentUserTurnId(),
          final: false,
        } as TranscriptEvent);
      }

      if (turnComplete) {
        this.sealTurns();
        this.emit('turnComplete');
      }
    }

    // User turn transcription fallback
    if (msg.serverContent?.userTurn?.parts) {
      for (const part of msg.serverContent.userTurn.parts) {
        if (part.text) {
          this.emit('transcript', {
            role: 'user',
            text: part.text,
            timestamp: Date.now(),
          } as TranscriptEvent);
        }
      }
    }

    // Tool call requested by model
    if (msg.toolCall?.functionCalls) {
      for (const call of msg.toolCall.functionCalls) {
        this.emit('toolCall', {
          callId: call.id,
          name: call.name,
          args: call.args || {},
        });
      }
    }

    // Usage metadata emitted by Gemini Live (supports camelCase and protobuf snake_case)
    const rawUsage: any =
      msg.usageMetadata ||
      msg.usage_metadata ||
      msg.serverContent?.usageMetadata ||
      msg.serverContent?.usage_metadata ||
      msg.serverContent?.modelTurn?.usageMetadata ||
      msg.serverContent?.modelTurn?.usage_metadata;
    if (rawUsage) {
      const { usage, cost } = this.costTracker.recordUsage(rawUsage);
      const usageEvent = {
        promptTokens: usage.promptTokens,
        candidatesTokens: usage.candidatesTokens,
        thoughtsTokens: usage.thoughtsTokens,
        totalTokens: usage.totalTokens,
        promptTokensDetails: usage.promptTokensDetails,
        candidatesTokensDetails: usage.candidatesTokensDetails,
        inputTextTokens: usage.inputTextTokens,
        inputAudioTokens: usage.inputAudioTokens,
        inputImageTokens: usage.inputImageTokens,
        outputTextTokens: usage.outputTextTokens,
        outputAudioTokens: usage.outputAudioTokens,
        searchQueriesCount: usage.searchQueriesCount,
        promptTokenCount: usage.promptTokens,
        candidatesTokenCount: usage.candidatesTokens,
        responseTokenCount: usage.candidatesTokens,
        thoughtsTokenCount: usage.thoughtsTokens,
        totalTokenCount: usage.totalTokens,
      };
      this.emit('usage', usageEvent);
      this.emit('cost', {
        ...cost,
        cost,
        usage: usageEvent,
      });
    }
  }

  public getUsage(): SessionUsage {
    return this.costTracker.getSnapshot().usage;
  }

  public getCost(): CostBreakdown {
    return this.costTracker.getSnapshot().cost;
  }

  public resetUsage(): void {
    this.costTracker.reset();
  }

  public getConnected(): boolean {
    return this.isConnected;
  }
}
