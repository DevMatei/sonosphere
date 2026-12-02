import type en from "../en/playlists";
import type { Translation } from "#locale-types";

export default {
  repeatTitle: "Tekrar tekrar",
  repeatBlurb: "Son 7 günde en çok dinlediğin parçalar",
  monthTitle: "Ayın favorileri",
  monthBlurb: "Son 30 günde en çok dinlediğin parçalar",
  favouritesTitle: "Tüm zamanların favorileri",
  favouritesBlurb: "Bugüne kadar en çok dinlediğin 50 parça",
  forgottenTitle: "Unutulan favoriler",
  forgottenBlurb: "Çok dinlediğin ama son 3 aydır açmadığın parçalar",
  freshTitle: "Yeni keşifler",
  freshBlurb: "İlk kez son 30 günde dinlediğin parçalar",
  yearAgoTitle: "Bir yıl önce",
  yearAgoBlurb: "Geçen yıl bu zamanlarda en çok dinlediklerin",
  lovedTitle: "Sevilen parçalar",
  lovedBlurb: "En son sevdiğin 50 parça",
  csvImport: "CSV'yi içe aktar",
  csvExport: "CSV'yi dışa aktar",
  csvFile: "Oynatma listesi CSV dosyası",
  csvTooLarge: "1 MB'tan büyük olmayan bir CSV dosyası seçin.",
  csvFormat:
    "Sanatçı ve parça sütunlarını içeren bir CSV kullanın. Yalnızca katalogda bulunan parçalar içe aktarılabilir.",
  csvPreview: "Maçların önizlemesi",
  csvPreviewSummary: "{matched} eşleşti · {unmatched} eşleşmedi",
  csvMatched: "Eşleşen parçalar",
  csvUnmatched: "Eşleşmeyen satırlar (atlandı)",
  csvRow: "Satır {row}: {artist} / {track}",
  csvMissingValue: "Eksik",
  saveCopy: "Bir kopyasını kaydet",
  copiedFrom: "{playlist}'den {owner} tarafından kopyalanmıştır",
} satisfies Translation<typeof en>;
