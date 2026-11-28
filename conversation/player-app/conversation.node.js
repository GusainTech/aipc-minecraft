import { formatConversation } from "../../decision/input-budget.js";
import { SCHEDULING_POLICY, runtimePolicies } from "../../runtime/player-app/runtime-policy.js";

function event(reason, label, description, outputs = {}) {
  return {
    kind: "event",
    label,
    color: "blue",
    description,
    inputs: {},
    outputs,
    executionOutputs: ["done"],
    coalesce: true,
    snapshotInputs: ["conversation"],
    subscribe({ conversation }, emit) {
      return conversation.subscribe(reason, emit);
    },
  };
}

export const on_session_start = event(
  "session_started",
  "Session start",
  "Starts a flow once when the companion session begins.",
);

export const on_chat = event(
  "message_received",
  "Chat received",
  "Starts a flow when someone else sends a chat message. Messages are recorded even while another flow runs.",
  { sender: "string", text: "string" },
);

export const on_revisit = event(
  "time_elapsed",
  "Revisit",
  "Starts a flow when the time set by schedule_revisit arrives.",
);

export const conversation_context = {
  kind: "task",
  label: "Conversation context",
  color: "blue",
  description:
    "Formats restored conversation across worlds and sessions as a compact transcript. Positive history_chars counts transcript text, including world/session headers, times and speakers. Zero includes all dialogue here; decide applies its input token budget.",
  inputs: {
    conversation: "object",
    history_chars: { type: "number", default: 0 },
  },
  outputs: { conversation: "object" },
  executionOutputs: ["done"],
  run({ conversation, history_chars = 0 }) {
    if (!Number.isFinite(history_chars) || history_chars < 0)
      throw new Error(
        "History budget must be zero (all messages) or a positive character count.",
      );
    if (!Array.isArray(conversation.messages))
      throw new Error("Conversation needs a messages array.");
    const candidate = start => formatConversation(conversation, conversation.messages.slice(start));
    let selected = candidate(0);
    if (history_chars && selected.transcript.length > history_chars && conversation.messages.length > 1) {


      let left = 1, right = conversation.messages.length - 1;
      while (left < right) {
        const middle = Math.floor((left + right) / 2);
        if (candidate(middle).transcript.length <= history_chars) right = middle;
        else left = middle + 1;
      }
      selected = candidate(left);
    }
    return {
      data: {
        conversation: selected,
      },
      exit: "done",
    };
  },
};

export const schedule_revisit = {
  kind: "task",
  label: "Schedule revisit",
  color: "amber",
  description:
    "Schedules the next decision about play and conversation. During active play, null uses default_revisit_seconds, or first_revisit_seconds after the session's first decision. Idle bed waits use in_bed_revisit_seconds as a minimum; zero disables that extension. These settings also govern fallback scheduling for this session. Conversation-only workflows retain event-only waiting.",
  runtimePolicies: runtimePolicies().filter(policy => ["play.scheduling", "play.initiative", "play.recovery"].includes(policy.id)),
  inputs: {
    revisit_after_seconds: "number|null",
    min_revisit_seconds: { type: "number", default: 1 },
    first_revisit_seconds: { type: "number", default: SCHEDULING_POLICY.first_revisit_seconds },
    default_revisit_seconds: { type: "number", default: SCHEDULING_POLICY.default_revisit_seconds },
    in_bed_revisit_seconds: { type: "number", default: SCHEDULING_POLICY.in_bed_revisit_seconds },
  },
  outputs: {},
  executionOutputs: ["done"],
  run(
    { revisit_after_seconds, min_revisit_seconds,
      first_revisit_seconds = SCHEDULING_POLICY.first_revisit_seconds,
      default_revisit_seconds = SCHEDULING_POLICY.default_revisit_seconds,
      in_bed_revisit_seconds = SCHEDULING_POLICY.in_bed_revisit_seconds },
    { conversation, play, record },
  ) {
    if (play?.enabled) play.scheduleRevisit(revisit_after_seconds, min_revisit_seconds, record,
      { first_revisit_seconds, default_revisit_seconds, in_bed_revisit_seconds });
    else conversation.schedule(revisit_after_seconds, min_revisit_seconds, record);
    return { data: {}, exit: "done" };
  },
};
