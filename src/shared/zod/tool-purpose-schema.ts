import { z } from "zod";

/** `purpose` parameter shared by every Shell tool. It only labels the tool call in the chat. */
export const shellPurposeSchema = z
  .string()
  .optional()
  .describe(
    'One short sentence (under 60 characters) saying what this command achieves, such as "Check which files changed", in the user\'s language. Do not repeat the command. Shown as the tool call title; it does not change how the command runs.',
  );

/** `purpose` parameter for file tools (read, write, edit, move, delete). It only labels the tool call in the chat. */
export const filePurposeSchema = z
  .string()
  .optional()
  .describe(
    'One short sentence (under 60 characters) saying why you are making this call on the file, such as "Check how the title is built", in the user\'s language. Do not repeat the path. Shown as the tool call title; it does not change what the tool does.',
  );

/** `purpose` parameter for search tools (grep, glob). It only labels the tool call in the chat. */
export const searchPurposeSchema = z
  .string()
  .optional()
  .describe(
    'One short sentence (under 60 characters) saying what you are looking for and why, such as "Find where titles are built", in the user\'s language. Do not repeat the pattern. Shown as the tool call title; it does not change the search.',
  );
