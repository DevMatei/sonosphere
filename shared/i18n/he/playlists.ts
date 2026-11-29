import type en from "../en/playlists";
import type { Translation } from "#locale-types";

export default {
  repeatTitle: "בלופ",
  repeatBlurb: "השירים שהכי ניגנת ב־7 הימים האחרונים",
  monthTitle: "הכי מושמעים החודש",
  monthBlurb: "השירים שהכי ניגנת ב־30 הימים האחרונים",
  favouritesTitle: "האהובים של כל הזמנים",
  favouritesBlurb: "50 השירים שהכי ניגנת אי פעם",
  forgottenTitle: "אהובים שנשכחו",
  forgottenBlurb: "שירים שניגנת הרבה, אבל לא ב־3 החודשים האחרונים",
  freshTitle: "תגליות טריות",
  freshBlurb: "שירים שניגנת לראשונה ב־30 הימים האחרונים",
  yearAgoTitle: "לפני שנה",
  yearAgoBlurb: "מה שהכי ניגנת בתקופה הזו בשנה שעברה",
  lovedTitle: "שירים אהובים",
  lovedBlurb: "50 השירים האחרונים שסימנת כאהובים",
} satisfies Translation<typeof en>;
