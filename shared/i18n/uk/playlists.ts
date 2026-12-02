import type en from "../en/playlists";
import type { Translation } from "#locale-types";

export default {
  repeatTitle: "На повторі",
  repeatBlurb: "Твої найпопулярніші треки за останні 7 днів",
  monthTitle: "Топ місяця",
  monthBlurb: "Твої найпопулярніші треки за останні 30 днів",
  favouritesTitle: "Улюблене всіх часів",
  favouritesBlurb: "Твої 50 найпопулярніших треків за весь час",
  forgottenTitle: "Забуті улюблені",
  forgottenBlurb: "Треки, які ти слухав часто, але не за останні 3 місяці",
  freshTitle: "Свіжі знахідки",
  freshBlurb: "Треки, які ти вперше послухав за останні 30 днів",
  yearAgoTitle: "Рік тому",
  yearAgoBlurb: "Що ти найбільше слухав приблизно в цей час торік",
  lovedTitle: "Вподобані треки",
  lovedBlurb: "50 треків, які ти вподобав нещодавно",
  csvImport: "Імпорт CSV",
  csvExport: "Експорт CSV",
  csvFile: "CSV-файл списку відтворення",
  csvTooLarge: "Виберіть файл CSV розміром не більше 1 МБ.",
  csvFormat:
    "Використовуйте CSV зі стовпцями виконавця та композиції. Можна імпортувати лише треки, які вже є в каталозі.",
  csvPreview: "Попередній перегляд матчів",
  csvPreviewSummary: "{matched} відповідає · {unmatched} не відповідає",
  csvMatched: "Зібрані треки",
  csvUnmatched: "Невідповідні рядки (пропущено)",
  csvRow: "Ряд {row}: {artist} / {track}",
  csvMissingValue: "Пропав безвісти",
  saveCopy: "Зберегти копію",
  copiedFrom: "Скопійовано з {playlist} на {owner}",
} satisfies Translation<typeof en>;
