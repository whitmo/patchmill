const START = "<!-- patchmill:feed:v1 -->";
const END = "<!-- /patchmill:feed:v1 -->";
const BLOCK =
  /(?:^|\n)<!-- patchmill:feed:v1 -->\n([^\n]*)\n<!-- \/patchmill:feed:v1 -->(?=\n|$)/g;
const STATUS = new Set([
  "ready",
  "inProgress",
  "needsInfo",
  "done",
  "unsuitable",
]);

function valid(entry) {
  if (!entry || typeof entry !== "object") return false;
  if (entry.kind === "status") return STATUS.has(entry.value);
  if (entry.kind === "comment")
    return (
      typeof entry.id === "string" &&
      !!entry.id &&
      typeof entry.body === "string" &&
      typeof entry.author === "string" &&
      typeof entry.createdAt === "string"
    );
  if (entry.kind === "proposal")
    return (
      !!entry.request &&
      typeof entry.request === "object" &&
      typeof entry.title === "string" &&
      typeof entry.body === "string" &&
      typeof entry.headRepository === "string" &&
      typeof entry.headBranch === "string" &&
      typeof entry.baseBranch === "string" &&
      typeof entry.draft === "boolean" &&
      ["open", "merged", "closed"].includes(entry.state)
    );
  return false;
}
function entries(notes) {
  if (typeof notes !== "string") throw new Error("Invalid dstask notes");
  const found = [...notes.matchAll(BLOCK)];
  if (
    found.length !== notes.split(START).length - 1 ||
    found.length !== notes.split(END).length - 1
  )
    throw new Error("Malformed Feed note marker");
  return found.map((match) => {
    let entry;
    try {
      entry = JSON.parse(match[1]);
    } catch {
      throw new Error("Malformed Feed note JSON");
    }
    if (!valid(entry)) throw new Error("Invalid Feed note entry");
    return entry;
  });
}
function append(notes, entry) {
  entries(notes);
  if (!valid(entry)) throw new Error("Invalid Feed note entry");
  return `${notes}${notes && !notes.endsWith("\n") ? "\n" : ""}${notes ? "\n" : ""}${START}\n${JSON.stringify(entry)}\n${END}\n`;
}
function humanText(notes) {
  entries(notes);
  return notes.replace(BLOCK, "").trim();
}
module.exports = { append, entries, humanText };
