// plan-reviewer-pi.ts
// plan-reviewer-version: __PLAN_REVIEWER_VERSION__
// Installed by plan-reviewer. Binary path injected at install time.
import { execFileSync } from "node:child_process";
import { Type } from "typebox";

const PLAN_REVIEWER_BIN = "__PLAN_REVIEWER_BIN__";
// Prompt-only shell snippet for slash-command instructions. Subprocess execution
// below intentionally uses the raw binary path with execFileSync argv separation.
const PLAN_REVIEWER_COMMAND = shellQuote(PLAN_REVIEWER_BIN);
const PLAN_REVIEW_TOOL_NAME = "plan_reviewer_submit_plan";

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

// Non-interactive sessions (pi -p, --mode json, subagents) report ctx.hasUI === false.
// Deactivate the tool there so Pi omits its declaration and promptGuidelines from the prompt.
function reconcilePlanReviewTool(pi: any, ctx: any): void {
  const active: string[] = pi.getActiveTools();
  const hasTool = active.includes(PLAN_REVIEW_TOOL_NAME);
  if (!ctx?.hasUI && hasTool) {
    pi.setActiveTools(active.filter((name: string) => name !== PLAN_REVIEW_TOOL_NAME));
  } else if (ctx?.hasUI && !hasTool) {
    pi.setActiveTools([...active, PLAN_REVIEW_TOOL_NAME]);
  }
}

function sendCommandPrompt(pi: any, ctx: any, prompt: string, queuedMessage: string): void {
  if (ctx.isIdle()) {
    pi.sendUserMessage(prompt);
  } else {
    pi.sendUserMessage(prompt, { deliverAs: "followUp" });
    if (ctx?.hasUI) {
      ctx.ui.notify(queuedMessage, "info");
    }
  }
}

function buildAnnotatePrompt(args: string): string {
  const trimmedArgs = args.trim();
  const explicitArgument = trimmedArgs
    ? `The user provided this explicit target argument: ${trimmedArgs}`
    : "The user did not provide an explicit target argument.";

  return `Open a markdown file in the plan-reviewer browser UI. Treat the result as feedback collection, not an approval gate.

${explicitArgument}

Resolve the target file using these rules in order:

1. If the user provided an explicit target argument, use it as the file path.
2. Otherwise, use the most recent markdown file mentioned in the conversation.
3. If no markdown file is available, write your last full response to a temporary \`.md\` file and use that path.

Tell the user which file you are opening, then run this with the bash tool:

\`\`\`bash
${PLAN_REVIEWER_COMMAND} review --approve-label "No issues" --deny-label "Leave feedback" <resolved-file>
\`\`\`

If stdout contains \`{"behavior":"allow"}\`, say: \`Review complete, no comments.\`

If stdout contains \`{"behavior":"deny","message":"<feedback>"}\`, say: \`Feedback received: <feedback>\` and treat it as revision instructions.

If there is no stdout, ask the user whether they copied a JSON decision from the browser UI.`;
}

const CODE_REVIEW_PROMPT = `Open the diff viewer for the current git branch in the plan-reviewer browser UI.
Use this before creating a PR to review and annotate the changes.

Run this with the bash tool:

\`\`\`bash
${PLAN_REVIEWER_COMMAND} code-review
\`\`\`

If stdout contains \`{"behavior":"allow"}\`, say: \`Review complete, proceeding with PR creation.\`

If stdout contains \`{"behavior":"deny","message":"<feedback>"}\`, say: \`Review feedback received: <feedback>\` and address it before creating the PR.

If there is no stdout, say: \`The code review process exited without a result.\` and ask whether to proceed.`;

export default function planReviewer(pi: any): void {
  pi.on("session_start", (_event: any, ctx: any) => {
    reconcilePlanReviewTool(pi, ctx);
  });

  pi.on("before_agent_start", (_event: any, ctx: any) => {
    reconcilePlanReviewTool(pi, ctx);
  });

  pi.registerCommand("plan-reviewer:annotate", {
    description: "Open a markdown file in the plan-reviewer browser UI for feedback",
    handler: async (args: string, ctx: any) => {
      sendCommandPrompt(
        pi,
        ctx,
        buildAnnotatePrompt(args),
        "Queued plan-reviewer annotation request.",
      );
    },
  });

  pi.registerCommand("plan-reviewer:code-review", {
    description: "Open the code review UI for the current git branch",
    handler: async (_args: string, ctx: any) => {
      sendCommandPrompt(
        pi,
        ctx,
        CODE_REVIEW_PROMPT,
        "Queued plan-reviewer code review request.",
      );
    },
  });

  pi.registerTool({
    name: "plan_reviewer_submit_plan",
    label: "Plan Review",
    description:
      "Submit a markdown plan file for human review before implementation. The reviewer opens a browser UI where the user can approve, deny, or annotate the plan.",
    promptSnippet: "Submit a markdown plan file for human approval before implementation.",
    promptGuidelines: [
      "Use plan_reviewer_submit_plan before implementation work that changes files or carries out a planned multi-step change. Do not use it for read-only inspection, answering questions, single explicit no-change commands, or opening the code-review UI itself.",
    ],
    parameters: Type.Object({
      filePath: Type.String({
        description: "Path to the markdown plan file to submit for review",
      }),
    }),
    async execute(
      _toolCallId: string,
      params: { filePath: string },
      _signal?: AbortSignal,
      _onUpdate?: any,
      ctx?: any,
    ) {
      if (ctx && !ctx.hasUI) {
        return {
          content: [
            {
              type: "text",
              text: "Plan review skipped: interactive UI is not available in this session.",
            },
          ],
          details: { approved: false, error: "no_ui" },
        };
      }
      const filePath = params.filePath.replace(/^@/, "");
      try {
        const stdout = execFileSync(PLAN_REVIEWER_BIN, ["review", filePath], {
          encoding: "utf-8",
          timeout: 600000,
        });
        const result = JSON.parse((stdout as string).trim());
        if (result.behavior === "allow") {
          return {
            content: [{ type: "text", text: "Plan APPROVED by reviewer." }],
            details: { approved: true },
          };
        }
        return {
          content: [
            {
              type: "text",
              text: `Plan DENIED by reviewer. Feedback:\n${
                result.message || "No message provided."
              }`,
            },
          ],
          details: { approved: false, message: result.message || null },
          terminate: true,
        };
      } catch (_err: any) {
        return {
          content: [
            {
              type: "text",
              text: "Plan review failed. Check that the plan file exists and retry.",
            },
          ],
          details: { approved: false, error: "plan_review_failed" },
        };
      }
    },
  });
}
