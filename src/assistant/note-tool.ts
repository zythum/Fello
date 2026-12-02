import { tool } from "ai";
import { z } from "zod";
import type { AssistantNote } from "./storage";
import { truncateToByteBudget } from "./output-limits";
import { runWithToolUpdates, type ToolUpdateSender } from "./tool-updates";

/** A guard against one runaway write, not a limit on how many notes there are. */
const MAX_NOTE_CHARS = 4_000;

type NoteStore = {
  loadNotes: () => Promise<AssistantNote[]>;
  addNote: (text: string) => Promise<AssistantNote>;
  deleteNote: (id: string) => Promise<AssistantNote | null>;
};

/** Local time as "2026-12-01 16:41", for the cards the user reads. */
function formatLocal(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function describeNote(note: AssistantNote): string {
  return `[${note.id}] ${formatLocal(note.createdAt)}\n${note.text}`;
}

/**
 * Scratch notes. The next Dream reads every note, records it in the memory or the diary, and
 * then clears the notes, so a note only lives until then.
 */
export function createNoteTools({
  notes,
  sendUpdate,
}: {
  notes: NoteStore;
  sendUpdate: ToolUpdateSender;
}) {
  return {
    note_add: tool({
      description:
        "Jot down a note. Use it when the user asks you to remember something, or for something you want to keep from this conversation: a decision, a to-do, a fact about the user, the state of a task in progress. The next Dream folds every note into your long-term memory and diary and then clears the notes. Returns the note id.",
      inputSchema: z.object({
        text: z
          .string()
          .min(1)
          .max(MAX_NOTE_CHARS)
          .describe("The note, self-contained so it still makes sense later."),
      }),
      execute: async ({ text }, { toolCallId }) => {
        // The card shows the whole note; the model only needs the id back.
        let added: AssistantNote | undefined;
        return runWithToolUpdates(
          sendUpdate,
          { toolCallId, title: "Add note", kind: "other", rawInput: { text } },
          async () => {
            added = await notes.addNote(text);
            return { id: added.id, createdAt: added.createdAt };
          },
          () => (added ? `Added note\n${describeNote(added)}` : "Added note."),
        );
      },
    }),

    note_list: tool({
      description:
        "List your notes from oldest to newest, with their ids. Notes are cleared by the next Dream, so this only shows what you noted since then.",
      inputSchema: z.object({}),
      execute: (_input, { toolCallId }) =>
        runWithToolUpdates(
          sendUpdate,
          { toolCallId, title: "List notes", kind: "other", rawInput: {} },
          async () => ({ notes: await notes.loadNotes() }),
          ({ notes: list }) =>
            truncateToByteBudget(
              list.length
                ? `${list.length} note(s)\n\n${list.map(describeNote).join("\n\n")}`
                : "No notes.",
            ),
        ),
    }),

    note_delete: tool({
      description:
        "Delete one note by id. Use it for a note that is wrong or no longer needed. To change a note, delete it and add a new one.",
      inputSchema: z.object({
        id: z.string().min(1).max(64).describe("The note id from note_add or note_list."),
      }),
      execute: async ({ id }, { toolCallId }) => {
        let removed: AssistantNote | null = null;
        return runWithToolUpdates(
          sendUpdate,
          { toolCallId, title: "Delete note", kind: "other", rawInput: { id } },
          async () => {
            removed = await notes.deleteNote(id);
            return { deleted: removed !== null };
          },
          () => (removed ? `Deleted note\n${describeNote(removed)}` : `No note with id ${id}.`),
        );
      },
    }),
  };
}
