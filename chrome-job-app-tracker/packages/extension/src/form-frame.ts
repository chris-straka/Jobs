/** What the page's bar and the save form framed inside it agree on. */

/** Session-storage slot for the one-time key that lets the form load. */
export const FORM_KEY = "formKey";
export const windowSlot = (key: string): string => "postingWindow:" + key;

/** Form to page. The page sees these too, so they say nothing private. */
export type FormMessage =
  { jat: "size"; height: number; wide: boolean } | { jat: "close" | "tuck" };
