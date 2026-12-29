// Attachments on a message (S-7), with no drawing and no Tauri in here so it can be tested alone.
// An attachment is { name, type, path, size, copied }: path is inside the session's folder.

export const MAX_FILES = 10;
export const MAX_BYTES = 20 * 1024 * 1024;

export const isImage = (a) => a.type.startsWith("image/");

// Which of `incoming` ({ name, size? }) may join `current`, and why the rest were left out.
export function admit(current, incoming) {
  const accepted = [];
  const refused = [];
  for (const file of incoming) {
    if (current.length + accepted.length >= MAX_FILES) refused.push({ name: file.name, reason: `a message takes up to ${MAX_FILES} files` });
    else if (file.size > MAX_BYTES) refused.push({ name: file.name, reason: `it is over 20 MB (${(file.size / 1_048_576).toFixed(1)} MB)` });
    else accepted.push(file);
  }
  return { accepted, refused };
}

// "Left out a.pdf: it is over 20 MB (30.0 MB)." One sentence per file.
export const refusalText = (refused) => refused.map(({ name, reason }) => `Left out ${name}: ${reason}.`).join(" ");

// Said before sending, never after: null when the model can take everything attached.
export function cannotSend(attachments, model) {
  if (!model?.images && attachments.some(isImage)) return `${model?.name ?? "This model"} cannot read images. Remove the image to send, or switch to a model that reads them.`;
  return null;
}

// Engines see each message's attachments without the shell's own fields.
export const forEngine = (attachments = []) => attachments.map(({ name, type, path }) => ({ name, type, path }));
