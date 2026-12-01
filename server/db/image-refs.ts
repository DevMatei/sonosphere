import { type SQLWrapper, sql } from "drizzle-orm";

/** Image ids linked from free text, matching the `image_text_refs` index expression. */
export const imageTextRefs = (text: SQLWrapper) => sql`image_text_refs(${text})`;
