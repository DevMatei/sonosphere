import type en from "../en/playlists";
import type { Translation } from "#locale-types";

export default {
  repeatTitle: "На повторе",
  repeatBlurb: "Твои самые прослушиваемые треки за последние 7 дней",
  monthTitle: "Лучшее за месяц",
  monthBlurb: "Твои самые прослушиваемые треки за последние 30 дней",
  favouritesTitle: "Любимое за всё время",
  favouritesBlurb: "50 твоих самых прослушиваемых треков за всё время",
  forgottenTitle: "Забытые любимцы",
  forgottenBlurb: "Треки, которые часто играли у тебя, но не в последние 3 месяца",
  freshTitle: "Свежие находки",
  freshBlurb: "Треки, впервые прослушанные за последние 30 дней",
  yearAgoTitle: "Год назад",
  yearAgoBlurb: "Что у тебя играло чаще всего примерно в это время год назад",
  lovedTitle: "Любимые треки",
  lovedBlurb: "50 треков, недавно отмеченных как любимые",
  csvImport: "Импортировать CSV",
  csvExport: "Экспорт в CSV",
  csvFile: "CSV-файл списка воспроизведения",
  csvTooLarge: "Выберите файл CSV размером не более 1 МБ.",
  csvFormat:
    "Используйте CSV-файл со столбцами «Исполнитель» и «Дорожка». Only tracks already in the catalog can be imported.",
  csvPreview: "Предварительный просмотр совпадений",
  csvPreviewSummary: "{matched} соответствует · {unmatched} не соответствует",
  csvMatched: "Совпадающие треки",
  csvUnmatched: "Несовпадающие строки (пропущены)",
  csvRow: "Строка {row}: {artist}/{track}",
  csvMissingValue: "Отсутствует",
  saveCopy: "Сохранить копию",
  copiedFrom: "Скопировано из {playlist} автором {owner}.",
} satisfies Translation<typeof en>;
