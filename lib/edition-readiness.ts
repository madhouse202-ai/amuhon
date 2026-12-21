type Edition = { id: string; textUrl: string; xhtmlUrl: string };

// Catalogue edition checks are independent of permission and publication.
export function editionBlockReason(work: Edition): string | null {
  if (!work.xhtmlUrl) return "XHTML本文がなく、テキスト版のルビ・外字は未検証です。";
  if (!work.textUrl) {
    if (work.id === "000790" && work.xhtmlUrl.endsWith("/files/790.html")) {
      return "このHTMLには本文領域（main_text）がありません。";
    }
    if (!/^https:\/\/(?:www\.)?aozora\.gr\.jp\/cards\//u.test(work.xhtmlUrl)) {
      return "外部サイトの版で、公式本文を照合できません。" +
        (work.id === "000362" ? "「源氏物語」の分冊版（005016など）を検索してください。" : "");
    }
    return "テキスト版の書誌がなく、本文版の照合が必要です。";
  }
  return null;
}

export function canSelectEdition(work: Edition, status?: string) {
  return !editionBlockReason(work) && status === "ready";
}
