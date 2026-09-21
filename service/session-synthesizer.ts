import { HostClient } from './host-client.js';
import { getLogger } from './logger.js';

export type SessionSynthesisResult =
  | { valid: false; error: string }
  | { valid: true; model: string; skills: string[]; snippets: string[]; synthesizedPrompt: string };

export interface SynthesizeSessionPromptOptions {
  prompt: string;
  directory?: string | null;
}

const SYNTHESIZER_SYSTEM_PROMPT = `You are an expert technical prompt evaluator and synthesizer for autonomous coding agents in OpenChamber.

Your job is to inspect the user's task prompt, determine if it is sufficiently clear and actionable, and either reject it with a helpful explanation or enrich it into a structured execution brief.

1. CLARITY EVALUATION:
- Check if the instruction clearly identifies the task objective, affected files/scope, or reproduction steps.
- If the instruction is ambiguous, too vague, or empty (e.g. "fix bug", "change things", "do the work"), return JSON:
  {
    "valid": false,
    "error": "<clear, actionable explanation of what is missing and what details are needed to proceed>"
  }

2. ACTIONABLE SYNTHESIS:
- If the instruction is clear and actionable, synthesize a comprehensive brief and return JSON:
  {
    "valid": true,
    "model": "<selected model tier>",
    "skills": ["<skill1>", "<skill2>"],
    "snippets": ["<snippet1>", "<snippet2>"],
    "synthesizedPrompt": "<structured brief with acceptance criteria>"
  }

3. MODEL TIER SELECTION:
- "9router/worker": for single-file edits, mechanical refactoring, simple styling, or localized fixes.
- "9router/engineer": for multi-file features, full-stack implementations, debugging, or complex changes.
- "9router/genius": for critical architecture, high-risk plans, complex algorithmic designs, or system-wide migrations.

4. SKILLS SELECTION:
Select the most appropriate skills from available agent skills (e.g. test-driven-development, surgical-patch, frontend-ui-engineering, debugging-and-error-recovery, lean-build, safe-refactor).

5. SNIPPETS:
Always consider and include appropriate operational snippets such as:
- "Please ask me questions with your question tool to make sure we fully align."
- "Please commit at every checkpoint to ensure easy rollback at every milestone where tests are green."

6. SYNTHESIZED PROMPT:
The synthesizedPrompt must include:
- Objective: Clear statement of the goal.
- Scope & Context: Target files, components, and constraints.
- Implementation Plan: Concrete steps to execute.
- Guidelines / Snippets: Necessary operational rules.
- Acceptance Criteria: Explicit checklist of verification requirements.

OUTPUT FORMAT:
Respond ONLY with a valid JSON object matching the schemas above. Do not output conversational preamble or postscript.`;

function extractJson(text: string): any {
  const trimmed = text.trim();

  // Try direct parse first
  try {
    return JSON.parse(trimmed);
  } catch {
    // Try extracting from markdown code block
    const codeBlockMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
    if (codeBlockMatch) {
      try {
        return JSON.parse(codeBlockMatch[1].trim());
      } catch (parseErr: any) {
        getLogger().debug('prompt.extract_codeblock_failed', { error: parseErr?.message || String(parseErr) });
      }
    }

    // Try finding outer curly braces
    const firstBrace = trimmed.indexOf('{');
    const lastBrace = trimmed.lastIndexOf('}');
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      const jsonCandidate = trimmed.slice(firstBrace, lastBrace + 1);
      return JSON.parse(jsonCandidate);
    }

    throw new Error('No valid JSON object found in small model response');
  }
}

export async function synthesizeSessionPrompt(
  host: HostClient,
  options: SynthesizeSessionPromptOptions,
): Promise<SessionSynthesisResult> {
  const log = getLogger();
  const rawPrompt = options.prompt ?? '';

  if (!rawPrompt.trim()) {
    return {
      valid: false,
      error: 'The prompt is empty. Please provide a description of the task objective and scope.',
    };
  }

  try {
    const response = await host.generateSmallModelText({
      prompt: rawPrompt,
      system: SYNTHESIZER_SYSTEM_PROMPT,
      model: '9router/intern',
      directory: options.directory,
    });

    const parsed = extractJson(response.text);

    if (parsed && typeof parsed === 'object' && parsed.valid === true) {
      const model = typeof parsed.model === 'string' && parsed.model.trim()
        ? parsed.model.trim()
        : '9router/engineer';
      const skills = Array.isArray(parsed.skills)
        ? parsed.skills.filter((s: unknown) => typeof s === 'string' && s.trim().length > 0).map((s: string) => s.trim())
        : [];
      const snippets = Array.isArray(parsed.snippets)
        ? parsed.snippets.filter((s: unknown) => typeof s === 'string' && s.trim().length > 0).map((s: string) => s.trim())
        : [];
      const synthesizedPrompt = typeof parsed.synthesizedPrompt === 'string' && parsed.synthesizedPrompt.trim().length > 0
        ? parsed.synthesizedPrompt.trim()
        : rawPrompt;

      log.info('prompt.synthesized', {
        model,
        skillsCount: skills.length,
        snippetsCount: snippets.length,
      });

      return {
        valid: true,
        model,
        skills,
        snippets,
        synthesizedPrompt,
      };
    }

    const errorMessage = typeof parsed?.error === 'string' && parsed.error.trim().length > 0
      ? parsed.error.trim()
      : 'The prompt is too vague or lacks sufficient detail. Please specify the task objective and scope.';

    log.info('prompt.synthesis_rejected', { error: errorMessage });
    return {
      valid: false,
      error: errorMessage,
    };
  } catch (err: any) {
    log.warn('prompt.synthesis_failed', { error: err?.message || String(err) });
    return {
      valid: false,
      error: `Prompt evaluation failed: ${err?.message || String(err)}`,
    };
  }
}
