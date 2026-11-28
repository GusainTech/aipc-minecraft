



export const MEETING_MARKER = "<!-- companion:meeting -->";

/** The prompt with the marker replaced by the section (or by nothing). A template without the marker stays as it is. */
export function withMeeting(prompt, section) {
  if (typeof prompt !== "string" || !prompt.includes(MEETING_MARKER)) return prompt;
  const text = typeof section === "string" && section.trim() ? `${section.trim()}\n\n` : "";
  return prompt.split(`${MEETING_MARKER}\n`).join(text).split(MEETING_MARKER).join(text);
}
